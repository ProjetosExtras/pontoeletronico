// Jornada "Compensado: horário e dia de trabalho flexível".
//
// Quando habilitada numa escala semanal, a apuração deixa de comparar cada dia
// com o horário/dia previsto e passa a comparar o total trabalhado com a carga
// horária prevista dentro do período de compensação (semanal ou mensal).
// Não se compensa horas entre períodos distintos. Excessos que ultrapassam os
// limites legais (diário/semanal) não entram na compensação: viram extras
// diretamente e são sinalizados.

import { addDays, format, startOfWeek } from 'date-fns';

export type FlexPeriod = 'semanal' | 'mensal';

export interface FlexConfig {
    enabled: boolean;
    period: FlexPeriod;
    /** Limite diário legal (CLT art. 59: 8h + 2h). */
    dailyLimitMinutes: number;
    /** Limite semanal legal (CF art. 7º, XIII: 44h). */
    weeklyLimitMinutes: number;
    /** Interjornada mínima (CLT art. 66: 11h). */
    minInterjornadaMinutes: number;
    /** Declaração de que existe acordo individual ou instrumento coletivo válido. */
    hasAgreement: boolean;
    agreementReference?: string;
    /**
     * Carga horária mensal contratual (só na apuração mensal). Quando informada,
     * o previsto do mês é este valor, e não a soma dos dias da escala.
     * Mês com admissão no meio é proporcional.
     */
    monthlyTargetMinutes?: number;
}

export const FLEX_DEFAULTS: FlexConfig = {
    enabled: false,
    period: 'semanal',
    dailyLimitMinutes: 600,
    weeklyLimitMinutes: 2640,
    minInterjornadaMinutes: 660,
    hasAgreement: false,
    agreementReference: '',
};

/** Chave usada dentro de work_shifts.schedule_json. Não é um dia da semana. */
export const FLEX_KEY = 'flex';

export const isWeekdayKey = (k: string) => /^[0-6]$/.test(k);

export const getFlexConfig = (scheduleJson: unknown): FlexConfig | null => {
    if (!scheduleJson || typeof scheduleJson !== 'object') return null;
    const raw = (scheduleJson as Record<string, unknown>)[FLEX_KEY] as Partial<FlexConfig> | undefined;
    if (!raw || !raw.enabled) return null;
    return { ...FLEX_DEFAULTS, ...raw, enabled: true };
};

/** Carga prevista de um dia da escala semanal (mesma regra do espelho). */
export const expectedMinutesFromDayCfg = (cfg?: { start?: string; end?: string }) => {
    if (!cfg?.start || !cfg?.end) return 0;
    const [h1, m1] = cfg.start.split(':').map(Number);
    const [h2, m2] = cfg.end.split(':').map(Number);
    let total = (h2 * 60 + m2) - (h1 * 60 + m1);
    if (total < 0) total += 1440;
    const expected = total > 500 ? total - 120 : (total > 360 ? total - 60 : total);
    return Math.max(0, expected);
};

export interface FlexDayInput {
    key: string; // yyyy-MM-dd
    date: Date;
    expectedMinutes: number;
    workedMinutes: number;
    intervalMinutes: number;
    hasAbono: boolean;
    firstIn?: Date;
    lastOut?: Date;
    /** Dia anterior à admissão/primeira batida: não entra na apuração. */
    excluded: boolean;
    /** Horário previsto (para a tolerância por marcação). */
    expectedStart?: Date;
    expectedEnd?: Date;
    expectedIntervalMinutes?: number;
    /**
     * Tolerância por marcação (CLT art. 58, §1º: 5 min por marcação, 10 min no dia).
     * Dentro dela o dia conta como a carga prevista: não gera falta nem extra.
     */
    toleranceMinutes?: number;
}

export interface FlexDayResult {
    /** Horas que entram no saldo do período. */
    compensableMinutes: number;
    /** Horas acima do limite diário/semanal: extras sem compensação. */
    excessMinutes: number;
    alerts: string[];
    /** Dia previsto sem trabalho, tratado pela compensação (não é falta). */
    compensatedAbsence: boolean;
    /** Dia previsto sem trabalho num período encerrado com saldo negativo que cobre o dia inteiro. */
    uncompensatedAbsence: boolean;
    /** Dia previsto sem trabalho compensado só em parte no período encerrado. */
    partiallyCompensatedAbsence?: boolean;
    /** Trabalho em dia de folga da escala, tratado pela compensação (não é extra). */
    workedOnDayOff: boolean;
    /** Falta lançada neste dia (saldo negativo do período distribuído nos dias). */
    faltasMinutes: number;
    /** Extra lançada neste dia (excesso legal + saldo positivo do período). */
    extrasMinutes: number;
}

export interface FlexPeriodResult {
    label: string;
    startKey: string;
    endKey: string;
    expectedMinutes: number;
    compensableMinutes: number;
    excessMinutes: number;
    /** Saldo positivo do período (além da carga prevista). */
    extrasMinutes: number;
    /** Saldo negativo do período, só gerado quando o período já encerrou. */
    faltasMinutes: number;
    normaisMinutes: number;
    closed: boolean;
}

export interface FlexResult {
    days: Map<string, FlexDayResult>;
    periods: FlexPeriodResult[];
    /** Último dia (yyyy-MM-dd) de cada período -> período. */
    periodByEndKey: Map<string, FlexPeriodResult>;
    totals: { normais: number; extras: number; faltas: number; excess: number };
}

const minutesBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60000);

/** Horas do dia que entram no saldo, já com a tolerância de marcação. */
const creditedMinutes = (d: FlexDayInput) => {
    const tol = d.toleranceMinutes ?? 0;
    if (tol <= 0 || d.expectedMinutes <= 0 || d.workedMinutes <= 0 || d.hasAbono) return d.workedMinutes;
    const diff = d.workedMinutes - d.expectedMinutes;
    if (diff === 0 || Math.abs(diff) > tol * 2) return d.workedMinutes;
    if (d.expectedStart && d.firstIn && Math.abs(minutesBetween(d.expectedStart, d.firstIn)) > tol) return d.workedMinutes;
    if (d.expectedEnd && d.lastOut && Math.abs(minutesBetween(d.expectedEnd, d.lastOut)) > tol) return d.workedMinutes;
    if (d.expectedIntervalMinutes && d.intervalMinutes > 0 && Math.abs(d.intervalMinutes - d.expectedIntervalMinutes) > tol) return d.workedMinutes;
    return d.expectedMinutes;
};

const fmtHM = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
};

/**
 * Apura um mês com jornada flexível.
 * @param days dias do mês, em ordem.
 * @param today início do dia de hoje (períodos que ainda não terminaram não geram falta).
 * @param prevLastOut última saída antes do mês (para checar interjornada no dia 1).
 */
export const computeFlexibleMonth = (
    days: FlexDayInput[],
    config: FlexConfig,
    today: Date,
    prevLastOut?: Date,
): FlexResult => {
    const dayResults = new Map<string, FlexDayResult>();
    if (days.length === 0) {
        return { days: dayResults, periods: [], periodByEndKey: new Map(), totals: { normais: 0, extras: 0, faltas: 0, excess: 0 } };
    }

    // 1) Limites diários, intervalos e interjornada.
    // 2) Limite semanal (semana de segunda a domingo, recortada no mês).
    const weeklyCompensable = new Map<string, number>();
    let lastOut = prevLastOut;

    for (const d of days) {
        const alerts: string[] = [];
        let compensable = 0;
        let excess = 0;

        if (!d.excluded) {
            compensable = creditedMinutes(d);
            if (d.hasAbono && d.workedMinutes === 0) {
                // Abono cobre a carga prevista do dia.
                compensable = d.expectedMinutes;
            }

            if (compensable > config.dailyLimitMinutes) {
                excess = compensable - config.dailyLimitMinutes;
                compensable = config.dailyLimitMinutes;
                alerts.push(`EXCEDE LIMITE DIÁRIO (${fmtHM(config.dailyLimitMinutes)})`);
            }

            const weekKey = format(startOfWeek(d.date, { weekStartsOn: 1 }), 'yyyy-MM-dd');
            const weekSoFar = weeklyCompensable.get(weekKey) || 0;
            if (weekSoFar + compensable > config.weeklyLimitMinutes) {
                const over = weekSoFar + compensable - config.weeklyLimitMinutes;
                excess += over;
                compensable -= over;
                alerts.push(`EXCEDE LIMITE SEMANAL (${fmtHM(config.weeklyLimitMinutes)})`);
            }
            weeklyCompensable.set(weekKey, weekSoFar + compensable);

            // Intervalo intrajornada (CLT art. 71).
            if (d.workedMinutes > 360 && d.intervalMinutes < 60) {
                alerts.push('INTERVALO < 1H');
            } else if (d.workedMinutes > 240 && d.workedMinutes <= 360 && d.intervalMinutes < 15) {
                alerts.push('INTERVALO < 15MIN');
            }

            // Interjornada (CLT art. 66).
            if (d.firstIn && lastOut) {
                const gap = minutesBetween(lastOut, d.firstIn);
                if (gap >= 0 && gap < config.minInterjornadaMinutes) {
                    alerts.push(`INTERJORNADA ${fmtHM(gap)}`);
                }
            }
        }

        if (d.lastOut) lastOut = d.lastOut;
        else if (d.firstIn) lastOut = d.firstIn;

        dayResults.set(d.key, {
            compensableMinutes: compensable,
            excessMinutes: excess,
            alerts,
            compensatedAbsence: !d.excluded && d.expectedMinutes > 0 && d.workedMinutes === 0 && !d.hasAbono,
            uncompensatedAbsence: false,
            faltasMinutes: 0,
            extrasMinutes: excess,
            workedOnDayOff: !d.excluded && d.expectedMinutes === 0 && d.workedMinutes > 0,
        });
    }

    // 3) Saldo por período de compensação.
    const groups: FlexDayInput[][] = [];
    if (config.period === 'mensal') {
        groups.push(days);
    } else {
        let current: FlexDayInput[] = [];
        let currentWeek = '';
        for (const d of days) {
            const wk = format(startOfWeek(d.date, { weekStartsOn: 1 }), 'yyyy-MM-dd');
            if (wk !== currentWeek && current.length > 0) {
                groups.push(current);
                current = [];
            }
            currentWeek = wk;
            current.push(d);
        }
        if (current.length > 0) groups.push(current);
    }

    const periods: FlexPeriodResult[] = [];
    const periodByEndKey = new Map<string, FlexPeriodResult>();
    const totals = { normais: 0, extras: 0, faltas: 0, excess: 0 };

    for (const g of groups) {
        const first = g[0];
        const last = g[g.length - 1];
        let expected = 0;
        let compensable = 0;
        let excess = 0;
        for (const d of g) {
            if (!d.excluded) expected += d.expectedMinutes;
            const r = dayResults.get(d.key)!;
            compensable += r.compensableMinutes;
            excess += r.excessMinutes;
        }

        // Carga mensal fixa (ex.: 45h/mês): substitui a soma dos dias da escala.
        if (config.period === 'mensal' && (config.monthlyTargetMinutes || 0) > 0) {
            const totalSched = g.reduce((a, d) => a + d.expectedMinutes, 0);
            const ratio = totalSched > 0
                ? expected / totalSched
                : g.filter((d) => !d.excluded).length / g.length;
            expected = Math.round(config.monthlyTargetMinutes! * ratio);
        }

        // Semana que cruza a virada do mês é recortada e fechada no último dia
        // do mês (o fechamento da folha encerra o período de apuração).
        const closed = addDays(last.date, 1).getTime() <= today.getTime();

        const diff = compensable - expected;
        const extras = diff > 0 ? diff : 0;
        const faltas = diff < 0 && closed ? -diff : 0;
        const normais = Math.min(compensable, expected);

        let remainingDeficit = faltas;
        // 1) Dia trabalhado abaixo da carga: a falta fica no próprio dia.
        for (const d of g) {
            if (remainingDeficit <= 0) break;
            if (d.excluded || d.workedMinutes <= 0 || d.expectedMinutes <= 0) continue;
            const r = dayResults.get(d.key)!;
            const short = d.expectedMinutes - r.compensableMinutes;
            if (short > 0) {
                const part = Math.min(short, remainingDeficit);
                r.faltasMinutes += part;
                remainingDeficit -= part;
            }
        }
        // 2) Dias ausentes cuja carga inteira ficou sem compensação viram FALTA
        //    (do último para o primeiro).
        for (let i = g.length - 1; i >= 0 && remainingDeficit > 0; i--) {
            const r = dayResults.get(g[i].key)!;
            if (r.compensatedAbsence && g[i].expectedMinutes <= remainingDeficit) {
                r.compensatedAbsence = false;
                r.uncompensatedAbsence = true;
                r.faltasMinutes = g[i].expectedMinutes;
                remainingDeficit -= g[i].expectedMinutes;
            }
        }
        // Falta parcial: o resto cai no dia ausente (compensado só em parte).
        for (let i = g.length - 1; i >= 0 && remainingDeficit > 0; i--) {
            const r = dayResults.get(g[i].key)!;
            if (r.compensatedAbsence) {
                const part = Math.min(remainingDeficit, g[i].expectedMinutes);
                r.compensatedAbsence = false;
                r.partiallyCompensatedAbsence = true;
                r.faltasMinutes = part;
                remainingDeficit -= part;
            }
        }

        // Saldo positivo: lançado nos dias em que se trabalhou a mais (primeiro os
        // dias de escala, depois o trabalho em folga).
        let remainingExtras = extras;
        for (const scheduled of [true, false]) {
            for (const d of g) {
                if (remainingExtras <= 0) break;
                if (d.excluded || d.workedMinutes <= 0 || (d.expectedMinutes > 0) !== scheduled) continue;
                const r = dayResults.get(d.key)!;
                const surplus = r.compensableMinutes - d.expectedMinutes;
                if (surplus > 0) {
                    const part = Math.min(surplus, remainingExtras);
                    r.extrasMinutes += part;
                    remainingExtras -= part;
                }
            }
        }

        // O que sobrar vai para o último dia com batida do período (ou o último dia previsto).
        const lastWorked = [...g].reverse().find((d) => !d.excluded && d.workedMinutes > 0);
        const lastExpected = [...g].reverse().find((d) => !d.excluded && d.expectedMinutes > 0);
        const target = lastWorked || lastExpected || last;
        if (remainingDeficit > 0) dayResults.get(target.key)!.faltasMinutes += remainingDeficit;
        if (remainingExtras > 0) dayResults.get(target.key)!.extrasMinutes += remainingExtras;

        const label = config.period === 'mensal'
            ? `SALDO MENSAL`
            : `SALDO SEMANA ${format(first.date, 'dd/MM')}-${format(last.date, 'dd/MM')}`;

        const p: FlexPeriodResult = {
            label,
            startKey: first.key,
            endKey: last.key,
            expectedMinutes: expected,
            compensableMinutes: compensable,
            excessMinutes: excess,
            extrasMinutes: extras,
            faltasMinutes: faltas,
            normaisMinutes: normais,
            closed,
        };
        periods.push(p);
        periodByEndKey.set(last.key, p);
        totals.normais += normais;
        totals.extras += extras + excess;
        totals.faltas += faltas;
        totals.excess += excess;
    }

    return { days: dayResults, periods, periodByEndKey, totals };
};

export const flexScheduleLabel = (config: FlexConfig) =>
    `COMPENSADO FLEXÍVEL - APURAÇÃO ${config.period === 'mensal' ? 'MENSAL' : 'SEMANAL'}`;
