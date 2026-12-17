// Escala padrão: escalas configuráveis vinculadas ao funcionário.
// Quando o funcionário tem escala padrão, ela é a única fonte do horário
// previsto no espelho e nos relatórios (ignora regras fixas por código e a
// opção de escala escolhida na tela), e é validada antes de gerar a folha.

import { addDays, differenceInCalendarDays, format, getDay } from 'date-fns';
import { supabase } from '@/lib/supabase';

export type StdKind = 'semanal' | 'ciclo';

export interface StdDay {
    start: string; // HH:mm
    end: string; // HH:mm (menor que start = vira a meia-noite; igual = 24h)
    break_minutes: number;
}

export interface StdConfig {
    days?: Record<string, StdDay>; // semanal: "0" (dom) .. "6" (sáb)
    cycle?: (StdDay | null)[]; // ciclo: null = folga
    anchor_date?: string; // ciclo: yyyy-MM-dd do 1º dia do ciclo
    sunday_off?: boolean; // ciclo: domingo sempre folga
    /**
     * Horários anteriores da escala (vigência). Cada item vale até valid_until
     * (inclusive), a partir do dia seguinte ao item anterior. O horário atual
     * (days/cycle acima) vale a partir do dia seguinte ao último item.
     */
    history?: StdVersion[];
}

export interface StdVersion {
    valid_until: string; // yyyy-MM-dd: último dia em que este horário valeu
    kind: StdKind;
    config: Omit<StdConfig, 'history'>;
}

export interface StandardSchedule {
    id: string;
    company_id?: string;
    name: string;
    description?: string | null;
    kind: StdKind;
    config: StdConfig;
    /** Coluna antiga: ignorada. A tolerância é a da CLT, definida nas Regras do Sistema. */
    tolerance_minutes?: number;
    /** Coluna antiga (compensação flexível, removida): ignorada. */
    flex?: unknown;
    active: boolean;
}

export interface DayPlan {
    start: string;
    end: string;
    breakMinutes: number;
    spanMinutes: number;
    expectedMinutes: number;
    crossesMidnight: boolean;
}

export const WEEK_DAYS = [
    { id: '1', short: 'SEG', label: 'Segunda' },
    { id: '2', short: 'TER', label: 'Terça' },
    { id: '3', short: 'QUA', label: 'Quarta' },
    { id: '4', short: 'QUI', label: 'Quinta' },
    { id: '5', short: 'SEX', label: 'Sexta' },
    { id: '6', short: 'SAB', label: 'Sábado' },
    { id: '0', short: 'DOM', label: 'Domingo' },
];

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMin = (t: string) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
};
export const fmtMin = (mins: number) => {
    const sign = mins < 0 ? '-' : '';
    const a = Math.abs(Math.round(mins));
    return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
};

/** Permanência (entrada→saída) em minutos. Entrada = saída significa 24h. */
export const spanMinutes = (d: StdDay) => {
    let span = toMin(d.end) - toMin(d.start);
    if (span <= 0) span += 1440;
    return span;
};

export const dayPlanOf = (d: StdDay): DayPlan => {
    const span = spanMinutes(d);
    const brk = Math.max(0, Number(d.break_minutes) || 0);
    return {
        start: d.start,
        end: d.end,
        breakMinutes: brk,
        spanMinutes: span,
        expectedMinutes: Math.max(0, span - brk),
        crossesMidnight: toMin(d.end) <= toMin(d.start),
    };
};

const parseDate = (iso: string) => new Date(`${iso.split('T')[0]}T00:00:00`);
export const isoDay = (d: Date) => format(d, 'yyyy-MM-dd');
export const shiftIsoDay = (iso: string, days: number) => isoDay(addDays(parseDate(iso), days));

/** Horários anteriores, do mais antigo para o mais novo. */
export const scheduleHistory = (s: StandardSchedule): StdVersion[] =>
    [...(s.config.history || [])]
        .filter((h) => h && h.valid_until && h.config)
        .sort((a, b) => a.valid_until.localeCompare(b.valid_until));

/** Data (yyyy-MM-dd) em que o horário atual começou a valer, ou null se não há horário anterior. */
export const currentSince = (s: StandardSchedule): string | null => {
    const h = scheduleHistory(s);
    return h.length ? shiftIsoDay(h[h.length - 1].valid_until, 1) : null;
};

/** O horário atual da escala, sem o histórico. */
export const currentVersion = (s: StandardSchedule): StandardSchedule => {
    const { history: _history, ...config } = s.config;
    return { ...s, config };
};

/** A escala com o horário que valia na data (sem o histórico). */
export const versionFor = (s: StandardSchedule, date: Date): StandardSchedule => {
    const key = isoDay(date);
    const v = scheduleHistory(s).find((h) => key <= h.valid_until);
    return v ? { ...s, kind: v.kind, config: { ...v.config } } : currentVersion(s);
};

/** Horário previsto para a data (conforme a vigência), ou null se for folga. */
export const planForDay = (schedule: StandardSchedule, date: Date): DayPlan | null => {
    const s = versionFor(schedule, date);
    if (s.kind === 'semanal') {
        const d = s.config.days?.[String(getDay(date))];
        return d ? dayPlanOf(d) : null;
    }
    const cycle = s.config.cycle || [];
    if (cycle.length === 0 || !s.config.anchor_date) return null;
    if (s.config.sunday_off && getDay(date) === 0) return null;
    const diff = differenceInCalendarDays(date, parseDate(s.config.anchor_date));
    const idx = ((diff % cycle.length) + cycle.length) % cycle.length;
    const d = cycle[idx];
    return d ? dayPlanOf(d) : null;
};

const workDays = (s: StandardSchedule): StdDay[] =>
    s.kind === 'semanal'
        ? Object.values(s.config.days || {})
        : (s.config.cycle || []).filter((d): d is StdDay => !!d);

export const hasNightWork = (s: StandardSchedule) =>
    workDays(s).some((d) => toMin(d.end) <= toMin(d.start));

export const longestSpan = (s: StandardSchedule) =>
    workDays(s).reduce((m, d) => Math.max(m, spanMinutes(d)), 0);

export interface ValidationResult {
    errors: string[];
    warnings: string[];
}

/** Regras de consistência e limites legais (CLT arts. 58, 59, 59-A, 66, 71; CF art. 7º XIII). */
export const validateStandardSchedule = (s: StandardSchedule): ValidationResult => {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!s.name || s.name.trim().length < 2) errors.push('Informe o nome da escala.');

    const checkDay = (d: StdDay, label: string) => {
        if (!TIME_RE.test(d.start) || !TIME_RE.test(d.end)) {
            errors.push(`${label}: horário inválido.`);
            return null;
        }
        const p = dayPlanOf(d);
        if (p.breakMinutes >= p.spanMinutes) {
            errors.push(`${label}: intervalo maior ou igual à permanência.`);
            return null;
        }
        if (p.expectedMinutes > 360 && p.breakMinutes < 60) {
            errors.push(`${label}: jornada acima de 6h exige intervalo mínimo de 1h (CLT art. 71).`);
        } else if (p.expectedMinutes > 240 && p.expectedMinutes <= 360 && p.breakMinutes < 15) {
            errors.push(`${label}: jornada de 4h a 6h exige intervalo mínimo de 15 min (CLT art. 71 §1º).`);
        }
        if (p.expectedMinutes > 360 && p.breakMinutes > 120) {
            warnings.push(`${label}: intervalo acima de 2h só é válido com acordo escrito ou convenção coletiva.`);
        }
        return p;
    };

    if (s.kind === 'semanal') {
        const days = s.config.days || {};
        const keys = Object.keys(days);
        if (keys.length === 0) errors.push('Marque pelo menos um dia de trabalho.');
        let weekly = 0;
        const plans: Record<string, DayPlan> = {};
        for (const k of keys) {
            const label = WEEK_DAYS.find((w) => w.id === k)?.label || `Dia ${k}`;
            const p = checkDay(days[k], label);
            if (!p) continue;
            plans[k] = p;
            weekly += p.expectedMinutes;
            if (p.expectedMinutes > 600) {
                errors.push(`${label}: jornada de ${fmtMin(p.expectedMinutes)} passa do limite de 10h/dia (CLT art. 59). Para 12h, use uma escala de ciclo (12x36).`);
            }
        }
        if (weekly > 2640) errors.push(`Carga semanal de ${fmtMin(weekly)} passa do limite de 44h (CF art. 7º, XIII).`);
        if (keys.length === 7) warnings.push('Nenhum dia de folga na semana: é obrigatório 1 descanso semanal remunerado (CF art. 7º, XV).');
        // Interjornada entre dias consecutivos da semana
        for (let i = 0; i < 7; i++) {
            const a = plans[String(i)];
            const b = plans[String((i + 1) % 7)];
            if (!a || !b) continue;
            const gap = 1440 - toMin(a.start) - a.spanMinutes + toMin(b.start);
            if (gap < 660) {
                const la = WEEK_DAYS.find((w) => w.id === String(i))?.label;
                errors.push(`Entre ${la} e o dia seguinte o descanso é de ${fmtMin(gap)}; o mínimo é 11h (CLT art. 66).`);
            }
        }
    } else {
        const cycle = s.config.cycle || [];
        if (cycle.length < 2 || cycle.length > 28) errors.push('O ciclo deve ter de 2 a 28 dias.');
        if (!s.config.anchor_date) errors.push('Informe a data de início do ciclo.');
        const plans = cycle.map((d, i) => (d ? checkDay(d, `Dia ${i + 1} do ciclo`) : null));
        if (!cycle.some(Boolean)) errors.push('O ciclo precisa de pelo menos um dia de trabalho.');
        if (cycle.length > 0 && cycle.every(Boolean)) {
            warnings.push(`Ciclo sem nenhum dia de folga: todos os dias${s.config.sunday_off ? ' (menos domingo)' : ''} serão previstos como trabalho. Para trabalhar só alguns dias da semana (ex.: seg, qua e sex), use o tipo Semanal.`);
        }
        plans.forEach((p, i) => {
            if (!p) return;
            if (p.spanMinutes > 720 && p.spanMinutes < 1440) {
                errors.push(`Dia ${i + 1} do ciclo: permanência de ${fmtMin(p.spanMinutes)} passa de 12h.`);
            }
            if (p.spanMinutes === 1440) {
                warnings.push(`Dia ${i + 1} do ciclo: turno de 24h depende de previsão em convenção/acordo coletivo.`);
            } else if (p.expectedMinutes > 600) {
                warnings.push(`Dia ${i + 1} do ciclo: jornada acima de 10h só vale como 12x36 com acordo (CLT art. 59-A).`);
            }
            // Interjornada até o próximo dia de trabalho do ciclo
            for (let k = 1; k <= cycle.length; k++) {
                const j = (i + k) % cycle.length;
                const n = plans[j];
                if (!n) continue;
                const gap = k * 1440 - toMin(p.start) - p.spanMinutes + toMin(n.start);
                if (gap < 660) errors.push(`Dia ${i + 1} para o dia ${j + 1} do ciclo: descanso de ${fmtMin(gap)}; o mínimo é 11h (CLT art. 66).`);
                if (p.spanMinutes > 600 && gap < 2160 && p.spanMinutes <= 720) {
                    errors.push(`Dia ${i + 1} do ciclo: jornada de 12h exige 36h de descanso em seguida (CLT art. 59-A); há ${fmtMin(gap)}.`);
                }
                break;
            }
        });
        const total = plans.reduce((a, p) => a + (p?.expectedMinutes || 0), 0);
        if (cycle.length > 0) {
            const avgWeek = (total / cycle.length) * 7;
            if (avgWeek > 2640 + 60) {
                warnings.push(`Média semanal de ${fmtMin(avgWeek)} acima de 44h.`);
            }
        }
    }

    return { errors: Array.from(new Set(errors)), warnings: Array.from(new Set(warnings)) };
};

/** Linhas da tabela "Horário de Trabalho" do espelho. */
export const scheduleRowsHtml = (s: StandardSchedule) => {
    const row = (label: string, d: StdDay) => {
        const p = dayPlanOf(d);
        if (p.breakMinutes === 0) {
            return `<tr><td>${label}</td><td>${d.start}</td><td> - </td><td> - </td><td>${d.end}</td></tr>`;
        }
        const half = Math.floor((p.spanMinutes - p.breakMinutes) / 2);
        const s1 = (toMin(d.start) + half) % 1440;
        const e2 = (s1 + p.breakMinutes) % 1440;
        const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        return `<tr><td>${label}</td><td>${d.start}</td><td>${hm(s1)}</td><td>${hm(e2)}</td><td>${d.end}</td></tr>`;
    };
    if (s.kind === 'semanal') {
        return WEEK_DAYS.filter((w) => s.config.days?.[w.id]).map((w) => row(w.short, s.config.days![w.id])).join('');
    }
    return (s.config.cycle || [])
        .map((d, i) => (d ? row(`D${i + 1}`, d) : `<tr><td>D${i + 1}</td><td colspan="4" style="text-align:center">FOLGA</td></tr>`))
        .join('');
};

export const describeSchedule = (s: StandardSchedule) => {
    if (s.kind === 'semanal') {
        const days = WEEK_DAYS.filter((w) => s.config.days?.[w.id]);
        const parts = days.map((w) => {
            const d = s.config.days![w.id];
            return `${w.short} ${d.start}-${d.end}`;
        });
        return parts.join(', ') || 'Sem dias';
    }
    const cycle = s.config.cycle || [];
    const work = cycle.filter(Boolean).length;
    const first = cycle.find(Boolean);
    return `Ciclo de ${cycle.length} dias (${work} de trabalho, ${cycle.length - work} de folga)${first ? ` · ${first.start}-${first.end}` : ''}${s.config.sunday_off ? ' · domingo folga' : ''}`;
};

export const scheduleLabel = (s: StandardSchedule) => `ESCALA PADRÃO: ${s.name.toUpperCase()}`;

/**
 * Escalas padrão vinculadas a cada funcionário (employee_id -> escala).
 * Se a tabela ainda não existir (SQL não aplicado), devolve vazio e o
 * sistema continua funcionando como antes.
 */
/** Escala padrão em que o funcionário esteve antes, até valid_until (inclusive). */
export interface EmployeeScheduleLink {
    schedule_id: string;
    valid_until: string; // yyyy-MM-dd
}

export const employeeLinks = (raw: unknown): EmployeeScheduleLink[] =>
    (Array.isArray(raw) ? raw : [])
        .filter((l): l is EmployeeScheduleLink => !!l && typeof l.schedule_id === 'string' && typeof l.valid_until === 'string')
        .sort((a, b) => a.valid_until.localeCompare(b.valid_until));

const MIN_DAY = '0000-01-01';
const MAX_DAY = '9999-12-31';

/**
 * Junta as escalas por onde o funcionário passou numa escala só, com o
 * histórico (vigência) de cada dia: até a data da troca valem os horários da
 * escala anterior, depois os da atual. As escalas anteriores que não existem
 * mais são ignoradas (o período delas fica com a escala seguinte).
 */
export const withEmployeeHistory = (
    current: StandardSchedule,
    links: EmployeeScheduleLink[],
    byId: Map<string, StandardSchedule>,
): StandardSchedule => {
    const segments = [
        ...links.map((l) => ({ s: byId.get(l.schedule_id), until: l.valid_until })),
        { s: current, until: MAX_DAY },
    ].filter((x): x is { s: StandardSchedule; until: string } => !!x.s);
    if (segments.length === 1) return current;

    const out: { until: string; kind: StdKind; config: Omit<StdConfig, 'history'> }[] = [];
    let segStart = MIN_DAY;
    for (const seg of segments) {
        const versions = [
            ...scheduleHistory(seg.s).map((h) => ({ until: h.valid_until, kind: h.kind, config: h.config })),
            { until: MAX_DAY, kind: seg.s.kind, config: currentVersion(seg.s).config },
        ];
        let vStart = MIN_DAY;
        for (const v of versions) {
            const lo = vStart > segStart ? vStart : segStart;
            const hi = v.until < seg.until ? v.until : seg.until;
            if (lo <= hi) out.push({ until: hi, kind: v.kind, config: v.config });
            if (v.until !== MAX_DAY) vStart = shiftIsoDay(v.until, 1);
        }
        if (seg.until !== MAX_DAY) segStart = shiftIsoDay(seg.until, 1);
    }
    const last = out.pop()!;
    return {
        ...current,
        kind: last.kind,
        config: { ...last.config, history: out.map((h) => ({ valid_until: h.until, kind: h.kind, config: h.config })) },
    };
};

export const loadStandardSchedules = async (companyId: string): Promise<Map<string, StandardSchedule>> => {
    const map = new Map<string, StandardSchedule>();
    // Com a vigência do vínculo (coluna standard_schedule_history), monta a escala
    // de cada funcionário juntando as escalas anteriores. Sem a coluna, usa só a atual.
    const [schedRes, empRes] = await Promise.all([
        supabase.from('standard_schedules').select('*').eq('company_id', companyId),
        supabase
            .from('employees')
            .select('id, standard_schedule_id, standard_schedule_history')
            .eq('company_id', companyId)
            .not('standard_schedule_id', 'is', null),
    ]);
    if (!schedRes.error && !empRes.error && schedRes.data && empRes.data) {
        const byId = new Map((schedRes.data as StandardSchedule[]).map((s) => [s.id, s]));
        for (const row of empRes.data as { id: string; standard_schedule_id: string; standard_schedule_history: unknown }[]) {
            const current = byId.get(row.standard_schedule_id);
            if (!current || !current.active) continue;
            map.set(row.id, withEmployeeHistory(current, employeeLinks(row.standard_schedule_history), byId));
        }
        return map;
    }
    const { data, error } = await supabase
        .from('employees')
        .select('id, standard_schedule_id, standard_schedules(*)')
        .eq('company_id', companyId)
        .not('standard_schedule_id', 'is', null);
    if (error || !data) return map;
    for (const row of data as unknown as { id: string; standard_schedules: StandardSchedule | null }[]) {
        if (row.standard_schedules && row.standard_schedules.active) map.set(row.id, row.standard_schedules);
    }
    return map;
};

/** Lança erro se a escala do funcionário for inválida (bloqueia a geração da folha). */
export const assertValidForTimesheet = (s: StandardSchedule, employeeName: string) => {
    const versions = [...scheduleHistory(s).map((h) => ({ ...s, kind: h.kind, config: h.config })), currentVersion(s)];
    for (const v of versions) {
        const { errors } = validateStandardSchedule(v);
        if (errors.length > 0) {
            throw new Error(`A escala padrão "${s.name}" de ${employeeName} é inválida e precisa ser corrigida antes de gerar a folha: ${errors.join(' ')}`);
        }
    }
};

const day = (start: string, end: string, break_minutes: number): StdDay => ({ start, end, break_minutes });
const week = (map: Record<string, StdDay>): StdConfig => ({ days: map });
const monFri = (d: StdDay) => ({ '1': d, '2': d, '3': d, '4': d, '5': d });

export const PRESETS: { label: string; kind: StdKind; config: () => StdConfig }[] = [
    { label: 'Seg-Sex 08-17 (1h)', kind: 'semanal', config: () => week(monFri(day('08:00', '17:00', 60))) },
    { label: 'Seg-Sex 08-18 + Sáb 08-12', kind: 'semanal', config: () => week({ ...monFri(day('08:00', '18:00', 120)), '6': day('08:00', '12:00', 0) }) },
    { label: 'Seg-Sex 07-16 + Sáb 08-12', kind: 'semanal', config: () => week({ ...monFri(day('07:00', '16:00', 60)), '6': day('08:00', '12:00', 0) }) },
    { label: 'Seg-Sex 4h (08-12)', kind: 'semanal', config: () => week(monFri(day('08:00', '12:00', 0))) },
    { label: '6x1 (08-16:20)', kind: 'ciclo', config: () => ({ cycle: [...Array(6)].map(() => day('08:00', '16:20', 60)).concat([null]) as (StdDay | null)[] }) },
    { label: '12x36 diurno', kind: 'ciclo', config: () => ({ cycle: [day('07:00', '19:00', 60), null] }) },
    { label: '12x36 noturno', kind: 'ciclo', config: () => ({ cycle: [day('19:00', '07:00', 60), null] }) },
    { label: '24x48', kind: 'ciclo', config: () => ({ cycle: [day('07:00', '07:00', 120), null, null] }) },
    { label: 'Dia sim/dia não 3h', kind: 'ciclo', config: () => ({ cycle: [day('08:00', '11:00', 0), null], sunday_off: true }) },
];
