// Situação do dia por funcionário (painel): quem atrasou, quanto, e quem faltou.
// Usa as mesmas regras do espelho de ponto: escala padrão, escala cadastrada,
// regras por matrícula, feriados, abono, admissão, tolerância da CLT e
// flexibilização dos dias de trabalho.

import { addDays, differenceInCalendarDays, format, getDay, startOfMonth } from 'date-fns';
import { supabase } from '@/lib/supabase';
import { loadStandardSchedules, planForDay, hasNightWork, longestSpan } from './standardSchedule';
import { loadHolidays } from './holidays';
import { loadDayClassifications, loadRuleSettings, toleranceFor, type RuleSettings } from './timesheetRules';

type Entry = { id: string; employee_id: string; timestamp: string; type?: string | null };
type Emp = {
    id: string;
    name: string;
    code?: string | null;
    admission_date?: string | null;
    shift_type?: string | null;
    work_shift_id?: string | null;
    work_shifts?: { name?: string; type?: string; schedule_json?: Record<string, { start?: string; end?: string }> & { start?: string } } | null;
};

export type DayStatusKind =
    | 'atraso'          // bateu a entrada depois do horário (fora da tolerância)
    | 'sem_marcacao'    // horário de entrada já passou e ainda não bateu
    | 'falta'           // jornada prevista já terminou sem nenhuma batida
    | 'a_classificar'   // flexibilização ligada: dia previsto sem batida, aguardando folga/falta
    | 'no_horario';     // bateu dentro da tolerância

export interface EmployeeDayStatus {
    employeeId: string;
    name: string;
    code: string;
    expectedStart: string; // HH:mm
    expectedMinutes: number;
    firstEntry?: string; // HH:mm
    lateMinutes: number;
    kind: DayStatusKind;
}

export interface DailySummary {
    date: Date;
    scheduled: number;
    late: EmployeeDayStatus[];       // atraso + sem_marcacao
    absent: EmployeeDayStatus[];     // falta
    toClassify: EmployeeDayStatus[]; // a_classificar
    onTime: EmployeeDayStatus[];
    toleranceMinutes: number;
    rules: RuleSettings;
}

const FORCE_12X36 = ['10', '14', '24', '26', '29', '31', '25', '34', '38'];
const TARGET_12X36 = ['30', '12', '10', '31', '13', '28', '11', '5', '22', '14', '26', '24', '25', '29', '34', '38'];
const NIGHT_CODES = ['10', '31', '26', '34'];
const CARGA_QUANDO_BATE = ['12', '32', '10', '31', '13', '28', '11', '26', '5', '22', '24', '25', '34', '38'];

const hm = (d: Date) => format(d, 'HH:mm');
const minutesOf = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

/** Horário previsto do dia (início e carga), igual ao espelho. Carga 0 = não trabalha no dia. */
function planToday(
    emp: Emp,
    day: Date,
    rules: RuleSettings,
    monthEntries: Entry[],
    todayEntries: Entry[],
    std: ReturnType<typeof planForDay> | null,
    hasStd: boolean,
    stdNight: boolean,
): { start: string; minutes: number; breakMinutes: number; is12x36: boolean; isNight: boolean } {
    const code = String(emp.code || '').trim();
    const dow = getDay(day);
    const hasEntryToday = todayEntries.some((e) => e.type !== 'abono');

    if (hasStd) {
        return { start: std?.start || '08:00', minutes: std?.expectedMinutes ?? 0, breakMinutes: std?.breakMinutes ?? 0, is12x36: stdNight, isNight: stdNight };
    }

    // Dias trabalhados no mês (detecção de 12x36 e sábado trabalhado)
    const byDay = new Map<string, Entry[]>();
    for (const e of monthEntries) {
        const k = format(new Date(e.timestamp), 'yyyy-MM-dd');
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k)!.push(e);
    }
    const workedKeys = [...byDay.keys()].sort();
    const longDays = workedKeys.filter((k) => {
        const arr = byDay.get(k)!.slice().sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        if (arr.length < 2) return false;
        return (new Date(arr[arr.length - 1].timestamp).getTime() - new Date(arr[0].timestamp).getTime()) / 60000 >= 600;
    }).length;
    const hasSaturdayWork = workedKeys.some((k) => getDay(new Date(`${k}T00:00:00`)) === 6);

    let is12x36 = false, isNight = false, is3hMorning = false, isStandard0918 = false;
    let isSegQuiSab716Sex711 = false, isSegSex716Sab812 = false, isSegSex08_18Sab812 = false, is4hMorning = false;
    let isSegSex08_11 = false, isSegSex08_12 = false, isSegDom0630_1550 = false, isCustomWeekly = false;
    let custom: Record<string, { start?: string; end?: string }> | null = null;

    if (emp.work_shifts && emp.work_shift_id) {
        const ws = emp.work_shifts;
        if (ws.type === '12x36') { is12x36 = true; if (ws.schedule_json?.start === '19:00') isNight = true; }
        else { isCustomWeekly = true; custom = ws.schedule_json || null; }
    } else if (emp.shift_type) {
        const t = emp.shift_type;
        is12x36 = t === '12x36' || t === '12x36_noturno';
        isNight = t === '12x36_noturno';
        is3hMorning = t === '3h_diurno';
        isStandard0918 = t === 'standard_09_18';
        isSegQuiSab716Sex711 = t === 'seg_qui_sab_7_16_sex_7_11';
        isSegSex716Sab812 = t === 'seg_sex_07_16_sab_08_12';
        isSegSex08_18Sab812 = t === 'seg_sex_08_18_sab_08_12';
        is4hMorning = t === '4h_matutino';
        isSegSex08_11 = t === 'seg_sex_08_11';
        isSegSex08_12 = t === 'seg_sex_08_12';
        isSegDom0630_1550 = t === 'seg_dom_0630_1550';
    } else {
        is12x36 = rules.deteccao_12x36 && workedKeys.length >= 3 && longDays >= 3 && longDays / workedKeys.length >= 0.5;
    }

    const hasExplicit = (emp.work_shifts && emp.work_shift_id) || (emp.shift_type && emp.shift_type !== 'auto');
    if (!hasExplicit) {
        if (code === '21') isSegQuiSab716Sex711 = true;
        if (code === '9') isSegSex08_18Sab812 = true;
        if (code === '17') isSegSex08_12 = true;
        if (code === '19' || code === '20') { isSegDom0630_1550 = true; is12x36 = false; }
    }
    if (TARGET_12X36.includes(code) && (!hasExplicit || FORCE_12X36.includes(code))) {
        is12x36 = true;
        isNight = NIGHT_CODES.includes(code);
        is3hMorning = false; isStandard0918 = false; isSegQuiSab716Sex711 = false; isCustomWeekly = false; isSegSex716Sab812 = false;
    }
    let is3hAlternating = emp.shift_type === '3h_alternado';
    if (code === '32') { is12x36 = false; is3hAlternating = true; }

    let anchor = workedKeys[0] ? new Date(`${workedKeys[0]}T00:00:00`) : startOfMonth(day);
    if (is12x36 || is3hMorning || is3hAlternating) {
        if (emp.admission_date) anchor = new Date(`${String(emp.admission_date).split('T')[0]}T00:00:00`);
        else if (code === '12' || code === '30') anchor = new Date('2024-01-01T00:00:00');
        if (['30', '12', '29', '32'].includes(code)) anchor = addDays(anchor, 1);
    }
    const alt = Math.abs(differenceInCalendarDays(day, anchor)) % 2 === 0;
    const isSatAlt = code === '2' || code === '3';

    let start = '08:00';
    let minutes = 0;
    if (isCustomWeekly && custom) {
        const cfg = custom[String(dow)];
        if (cfg?.start && cfg?.end) {
            start = cfg.start;
            let span = minutesOf(cfg.end) - minutesOf(cfg.start);
            if (span < 0) span += 1440;
            minutes = Math.max(0, span > 500 ? span - 120 : (span > 360 ? span - 60 : span));
        }
    } else if (isSegSex716Sab812) {
        start = dow === 6 ? '08:00' : '07:00';
        minutes = dow >= 1 && dow <= 5 ? 480 : (dow === 6 ? 240 : 0);
    } else if (is4hMorning) {
        minutes = dow >= 1 && dow <= 5 ? 240 : 0;
    } else if (isSegQuiSab716Sex711) {
        start = '07:00';
        minutes = dow >= 1 && dow <= 4 ? 480 : dow === 5 ? 240 : dow === 6 ? 480 : 0;
    } else if (is12x36) {
        start = isNight ? '19:00' : '07:00';
        minutes = CARGA_QUANDO_BATE.includes(code) ? (hasEntryToday ? 660 : 0) : (alt ? 660 : 0);
    } else if (is3hAlternating) {
        minutes = dow === 0 ? 0 : (alt ? 180 : 0);
    } else if (is3hMorning) {
        minutes = dow >= 1 && dow <= 5 ? 180 : (dow === 6 && hasSaturdayWork ? 180 : 0);
    } else if (isSegSex08_11) {
        minutes = dow >= 1 && dow <= 5 ? 180 : 0;
    } else if (isSegSex08_12) {
        minutes = dow >= 1 && dow <= 5 ? 240 : 0;
    } else if (isSegSex08_18Sab812) {
        minutes = dow >= 1 && dow <= 5 ? 480 : (dow === 6 ? 240 : 0);
    } else if (isSegDom0630_1550) {
        start = '06:30';
        minutes = 440;
    } else {
        if (isStandard0918 || code === '3') start = dow === 6 && isSatAlt && hasEntryToday ? '08:00' : '09:00';
        if (dow === 0) minutes = 0;
        else if (dow === 6) minutes = isSatAlt ? (hasEntryToday ? 480 : 0) : (code === '6' ? 240 : (hasSaturdayWork ? 240 : 0));
        else minutes = 480;
    }

    let breakMinutes = minutes > 360 ? 60 : (minutes > 240 ? 15 : 0);
    if (isSegDom0630_1550) breakMinutes = 120;
    if (isCustomWeekly && custom?.[String(dow)]?.start && custom?.[String(dow)]?.end) {
        const cfg = custom[String(dow)];
        let span = minutesOf(cfg.end!) - minutesOf(cfg.start!);
        if (span < 0) span += 1440;
        breakMinutes = Math.max(0, span - minutes);
    }
    return { start, minutes, breakMinutes, is12x36, isNight };
}

/** Situação de todos os funcionários no dia (padrão: hoje). */
export async function loadDailySummary(day: Date = new Date()): Promise<DailySummary> {
    const { data: { user } } = await supabase.auth.getUser();
    const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', user?.id).single();
    const companyId = profile?.company_id as string | undefined;
    if (!companyId) throw new Error('Empresa não encontrada');

    const dayStart = new Date(day); dayStart.setHours(0, 0, 0, 0);
    const dayKey = format(dayStart, 'yyyy-MM-dd');
    const monthStart = startOfMonth(dayStart);
    const now = new Date();

    const rules = await loadRuleSettings(companyId);
    const [empRes, entRes, stdMap, holidays, classMap] = await Promise.all([
        supabase.from('employees').select('id, name, code, admission_date, shift_type, work_shift_id, work_shifts(name, type, schedule_json)').eq('company_id', companyId).order('name'),
        supabase.from('time_entries').select('id, employee_id, timestamp, type').eq('company_id', companyId)
            .gte('timestamp', monthStart.toISOString()).lt('timestamp', addDays(dayStart, 1).toISOString()).order('timestamp'),
        rules.escala_padrao ? loadStandardSchedules(companyId) : Promise.resolve(new Map() as Awaited<ReturnType<typeof loadStandardSchedules>>),
        rules.feriados ? loadHolidays(companyId, dayStart, dayStart) : Promise.resolve(new Map() as Awaited<ReturnType<typeof loadHolidays>>),
        rules.flexibilizacao_dias ? loadDayClassifications(companyId, dayKey, dayKey) : Promise.resolve(new Map<string, Map<string, 'folga' | 'falta'>>()),
    ]);
    if (empRes.error) throw empRes.error;

    const entriesByEmp = new Map<string, Entry[]>();
    for (const e of (entRes.data || []) as Entry[]) {
        if (!entriesByEmp.has(e.employee_id)) entriesByEmp.set(e.employee_id, []);
        entriesByEmp.get(e.employee_id)!.push(e);
    }

    const tol = toleranceFor(rules);
    const isHolidayOff = !!holidays.get(dayKey)?.day_off;
    const summary: DailySummary = { date: dayStart, scheduled: 0, late: [], absent: [], toClassify: [], onTime: [], toleranceMinutes: tol, rules };

    for (const emp of (empRes.data || []) as unknown as Emp[]) {
        if (/inativ/i.test(String(emp.code || ''))) continue; // matrícula marcada como inativa
        const admission = emp.admission_date ? new Date(`${String(emp.admission_date).split('T')[0]}T00:00:00`) : null;
        if (admission && admission.getTime() > dayStart.getTime()) continue; // antes da admissão

        const monthEntries = entriesByEmp.get(emp.id) || [];
        const todayEntries = monthEntries.filter((e) => format(new Date(e.timestamp), 'yyyy-MM-dd') === dayKey);
        const std = stdMap.get(emp.id) ?? null;
        const stdNight = !!std && (hasNightWork(std) || (std.kind === 'ciclo' && longestSpan(std) >= 600));
        const plan = planToday(emp, dayStart, rules, monthEntries, todayEntries, std ? planForDay(std, dayStart) : null, !!std, stdNight);
        if (plan.minutes <= 0) continue; // não trabalha hoje
        if (isHolidayOff) continue; // feriado que dispensa o expediente
        if (todayEntries.some((e) => e.type === 'abono')) continue; // abono no dia

        summary.scheduled++;
        const code = String(emp.code || '').trim();
        const base = { employeeId: emp.id, name: emp.name, code, expectedMinutes: plan.minutes };

        // Entrada do dia. Na jornada noturna, batidas da manhã são saída do turno de ontem.
        let punches = todayEntries.filter((e) => e.type !== 'abono');
        const startMin = minutesOf(plan.start);
        if (startMin >= 18 * 60) punches = punches.filter((e) => new Date(e.timestamp).getHours() >= 12);
        const first = punches.find((e) => e.type === 'entrada') || punches[0];

        let expectedStart = plan.start;
        if (first && plan.is12x36 && !plan.isNight && plan.start === '07:00' && new Date(first.timestamp).getHours() >= 18) expectedStart = '19:00';
        const expected = new Date(dayStart); expected.setHours(Math.floor(minutesOf(expectedStart) / 60), minutesOf(expectedStart) % 60, 0, 0);

        if (first) {
            const late = Math.round((new Date(first.timestamp).getTime() - expected.getTime()) / 60000);
            const row: EmployeeDayStatus = { ...base, expectedStart, firstEntry: hm(new Date(first.timestamp)), lateMinutes: Math.max(0, late), kind: 'no_horario' };
            // CLT art. 58, §1º: até a tolerância não conta; passou, conta o tempo todo
            if (late > tol) { row.kind = 'atraso'; summary.late.push(row); }
            else { row.lateMinutes = 0; summary.onTime.push(row); }
            continue;
        }

        // Sem batida
        const lateSoFar = Math.round((now.getTime() - expected.getTime()) / 60000);
        if (lateSoFar <= tol) continue; // ainda não chegou a hora
        const expectedEnd = new Date(expected.getTime() + (plan.minutes + plan.breakMinutes) * 60000);
        if (now.getTime() >= expectedEnd.getTime()) {
            if (rules.flexibilizacao_dias) {
                const cls = classMap.get(emp.id)?.get(dayKey);
                if (cls === 'folga') continue;
                if (cls !== 'falta') { summary.toClassify.push({ ...base, expectedStart, lateMinutes: 0, kind: 'a_classificar' }); continue; }
            }
            summary.absent.push({ ...base, expectedStart, lateMinutes: plan.minutes, kind: 'falta' });
        } else {
            summary.late.push({ ...base, expectedStart, lateMinutes: lateSoFar, kind: 'sem_marcacao' });
        }
    }

    summary.late.sort((a, b) => b.lateMinutes - a.lateMinutes);
    summary.absent.sort((a, b) => a.name.localeCompare(b.name));
    return summary;
}
