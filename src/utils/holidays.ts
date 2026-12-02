// Feriados cadastrados por empresa. Aparecem no espelho de ponto e, quando
// dispensam o expediente (day_off), não geram falta.

import { addDays, format } from 'date-fns';
import { supabase } from '@/lib/supabase';

export type HolidayScope = 'nacional' | 'estadual' | 'municipal' | 'facultativo' | 'empresa';

export interface Holiday {
    id: string;
    company_id?: string;
    holiday_date: string; // yyyy-MM-dd
    name: string;
    scope: HolidayScope;
    recurring: boolean;
    day_off: boolean;
}

export const SCOPE_LABELS: Record<HolidayScope, string> = {
    nacional: 'Nacional',
    estadual: 'Estadual',
    municipal: 'Municipal',
    facultativo: 'Ponto facultativo',
    empresa: 'Da empresa',
};

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export const easterSunday = (year: number) => {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
};

/** Feriados nacionais (Leis 662/1949, 6.802/1980, 14.759/2023) e pontos facultativos usuais. */
export const nationalHolidays = (year: number): Omit<Holiday, 'id'>[] => {
    const easter = easterSunday(year);
    const iso = (d: Date) => format(d, 'yyyy-MM-dd');
    const fixed = (m: number, d: number) => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const n = (holiday_date: string, name: string, scope: HolidayScope = 'nacional', day_off = true) =>
        ({ holiday_date, name, scope, recurring: false, day_off });
    return [
        n(fixed(1, 1), 'Confraternização Universal'),
        n(iso(addDays(easter, -48)), 'Carnaval (segunda-feira)', 'facultativo', false),
        n(iso(addDays(easter, -47)), 'Carnaval (terça-feira)', 'facultativo', false),
        n(iso(addDays(easter, -2)), 'Sexta-feira Santa'),
        n(fixed(4, 21), 'Tiradentes'),
        n(fixed(5, 1), 'Dia do Trabalho'),
        n(iso(addDays(easter, 60)), 'Corpus Christi', 'facultativo', false),
        n(fixed(9, 7), 'Independência do Brasil'),
        n(fixed(10, 12), 'Nossa Senhora Aparecida'),
        n(fixed(11, 2), 'Finados'),
        n(fixed(11, 15), 'Proclamação da República'),
        n(fixed(11, 20), 'Dia Nacional de Zumbi e da Consciência Negra'),
        n(fixed(12, 25), 'Natal'),
    ].sort((a, b) => a.holiday_date.localeCompare(b.holiday_date));
};

/**
 * Feriados do período, por dia (yyyy-MM-dd). Inclui os recorrentes (mesmo dia/mês
 * em qualquer ano). Se a tabela ainda não existir, devolve vazio.
 */
export const loadHolidays = async (companyId: string, start: Date, end: Date): Promise<Map<string, Holiday>> => {
    const map = new Map<string, Holiday>();
    const { data, error } = await supabase
        .from('holidays')
        .select('*')
        .eq('company_id', companyId)
        .or(`recurring.eq.true,and(holiday_date.gte.${format(start, 'yyyy-MM-dd')},holiday_date.lte.${format(end, 'yyyy-MM-dd')})`);
    if (error || !data) return map;
    const rows = data as Holiday[];
    for (let d = new Date(start); d.getTime() <= end.getTime(); d = addDays(d, 1)) {
        const key = format(d, 'yyyy-MM-dd');
        const md = key.slice(5);
        // Um feriado com data exata tem prioridade sobre um recorrente no mesmo dia.
        const exact = rows.find((h) => !h.recurring && h.holiday_date === key);
        const rec = rows.find((h) => h.recurring && h.holiday_date.slice(5) === md);
        const chosen = exact || rec;
        if (chosen) map.set(key, chosen);
    }
    return map;
};

/** Texto curto para a folha de ponto. */
export const holidayObs = (h: Holiday) =>
    h.day_off ? `FERIADO: ${h.name.toUpperCase()}` : `PONTO FACULTATIVO: ${h.name.toUpperCase()}`;
