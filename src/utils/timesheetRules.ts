// Regras usadas na geração da folha de ponto (espelho, extras e atrasos).
// As configuráveis ficam em timesheet_rule_settings (uma linha por empresa);
// sem linha, ou sem a tabela, vale o padrão (todas ligadas = comportamento atual).

import { supabase } from '@/lib/supabase';

export interface RuleSettings {
    /** CLT art. 58, §1º: variações de até X min por marcação (2X no dia) não contam. */
    tolerancia: boolean;
    /** Tolerância por marcação quando o funcionário não tem escala padrão. */
    tolerancia_minutos: number;
    feriados: boolean;
    escala_padrao: boolean;
    compensacao_flexivel: boolean;
    /** Reconhece 12x36 pelas batidas quando o funcionário não tem escala definida. */
    deteccao_12x36: boolean;
    /** No 12x36 sem batida de intervalo, desconta o intervalo previsto (pré-assinalado). */
    intervalo_pre_assinalado: boolean;
}

export type ToggleRuleKey = Exclude<keyof RuleSettings, 'tolerancia_minutos'>;

export const RULE_DEFAULTS: RuleSettings = {
    tolerancia: true,
    tolerancia_minutos: 5,
    feriados: true,
    escala_padrao: true,
    compensacao_flexivel: true,
    deteccao_12x36: true,
    intervalo_pre_assinalado: true,
};

export const RULES_TABLE = 'timesheet_rule_settings';

export const normalizeRuleSettings = (raw: unknown): RuleSettings => {
    const s = { ...RULE_DEFAULTS, ...((raw && typeof raw === 'object') ? raw as Partial<RuleSettings> : {}) };
    const tol = Number(s.tolerancia_minutos);
    s.tolerancia_minutos = Number.isFinite(tol) ? Math.min(10, Math.max(0, Math.round(tol))) : RULE_DEFAULTS.tolerancia_minutos;
    return s;
};

/** Regras da empresa. Se a tabela ainda não existir, devolve o padrão. */
export const loadRuleSettings = async (companyId: string): Promise<RuleSettings> => {
    const { data, error } = await supabase
        .from(RULES_TABLE)
        .select('settings')
        .eq('company_id', companyId)
        .maybeSingle();
    if (error || !data) return { ...RULE_DEFAULTS };
    return normalizeRuleSettings(data.settings);
};

/** Tolerância por marcação efetiva: 0 com a regra desligada. */
export const toleranceFor = (rules: RuleSettings, std?: { tolerance_minutes: number } | null) =>
    !rules.tolerancia ? 0 : (std ? std.tolerance_minutes : rules.tolerancia_minutos);

// ---------------------------------------------------------------------
// Catálogo exibido na página "Regras do Sistema"
// ---------------------------------------------------------------------

export type RuleCategory = 'configuravel' | 'legal' | 'matricula';

export interface RuleInfo {
    key: string;
    title: string;
    description: string;
    basis?: string;
    category: RuleCategory;
    /** Chave da configuração quando a regra pode ser ligada/desligada. */
    toggle?: ToggleRuleKey;
    appliesTo: string[];
}

const ALL = ['Espelho', 'Extras', 'Atrasos'];

export const RULE_CATALOG: RuleInfo[] = [
    // Configuráveis
    {
        key: 'tolerancia', toggle: 'tolerancia', category: 'configuravel', appliesTo: ALL,
        title: 'Tolerância de marcação',
        basis: 'CLT art. 58, §1º',
        description: 'Variações de até 5 min por marcação, limitadas a 10 min no dia, não geram falta nem hora extra. Se passar do limite, conta o tempo todo. Na escala padrão vale a tolerância cadastrada na escala.',
    },
    {
        key: 'feriados', toggle: 'feriados', category: 'configuravel', appliesTo: ALL,
        title: 'Feriados',
        description: 'Os feriados cadastrados aparecem na folha. Nos que dispensam o expediente, quem estava escalado e não trabalhou não leva falta.',
    },
    {
        key: 'escala_padrao', toggle: 'escala_padrao', category: 'configuravel', appliesTo: ALL,
        title: 'Escala padrão prevalece',
        description: 'O funcionário vinculado a uma escala padrão segue essa escala, acima da escala cadastrada, das regras por matrícula e da opção escolhida na tela. A escala é validada antes de gerar a folha.',
    },
    {
        key: 'compensacao_flexivel', toggle: 'compensacao_flexivel', category: 'configuravel', appliesTo: ALL,
        title: 'Compensação de horário flexível',
        basis: 'CLT art. 59, §§ 2º, 5º e 6º',
        description: 'Nas escalas com jornada flexível, faltas e extras são apurados pelo saldo da semana ou do mês e lançados nos dias em que ocorreram. Respeita os limites de 10h/dia e 44h/semana e alerta intervalo e interjornada.',
    },
    {
        key: 'deteccao_12x36', toggle: 'deteccao_12x36', category: 'configuravel', appliesTo: ALL,
        title: 'Detecção automática de 12x36',
        description: 'Quando o funcionário não tem escala definida, reconhece 12x36 se pelo menos metade dos dias trabalhados (mínimo 3) tiver jornada de 10h ou mais.',
    },
    {
        key: 'intervalo_pre_assinalado', toggle: 'intervalo_pre_assinalado', category: 'configuravel', appliesTo: ALL,
        title: 'Intervalo pré-assinalado no 12x36',
        basis: 'CLT art. 74, §2º; Portaria 671/2021',
        description: 'No 12x36 com só entrada e saída, desconta o intervalo previsto do total trabalhado e marca o intervalo com (^) na folha.',
    },

    // Legais / fixas
    {
        key: 'falta_ausencia', category: 'legal', appliesTo: ALL,
        title: 'Falta por ausência',
        description: 'Dia de escala já passado sem nenhuma batida e sem abono conta a carga prevista do dia como falta.',
    },
    {
        key: 'abono', category: 'legal', appliesTo: ALL,
        title: 'Abono e férias',
        description: 'Dia com abono (atestado, férias, folga concedida etc.) não gera falta. Justificativas com "FÉRIAS" aparecem como FÉRIAS na folha.',
    },
    {
        key: 'admissao', category: 'legal', appliesTo: ALL,
        title: 'Dias antes da admissão',
        description: 'Dias anteriores à data de admissão não entram na apuração: não geram falta, extra nem horas normais.',
    },
    {
        key: 'intervalo_previsto', category: 'legal', appliesTo: ALL,
        title: 'Intervalo intrajornada previsto',
        basis: 'CLT art. 71',
        description: 'Jornada acima de 6h prevê 1h de intervalo; de 4h a 6h, 15 min. Intervalo maior que o previsto conta como falta; menor, como extra (sujeito à tolerância).',
    },
    {
        key: 'adicional_noturno', category: 'legal', appliesTo: ['Espelho', 'Extras'],
        title: 'Adicional noturno',
        basis: 'CLT art. 73; Súmula 60 TST',
        description: 'Horas a partir das 22h contam com a hora noturna reduzida (52min30s), inclusive a prorrogação após as 5h.',
    },
    {
        key: 'virada_noturna', category: 'legal', appliesTo: ALL,
        title: 'Jornada que vira o dia',
        description: 'Batidas da madrugada seguinte são somadas à jornada iniciada à noite, para não gerar falta num dia e extra no outro.',
    },
    {
        key: 'marcacao_manual', category: 'legal', appliesTo: ['Espelho'],
        title: 'Marcação manual identificada',
        basis: 'Portaria 671/2021',
        description: 'Batidas incluídas ou ajustadas manualmente aparecem com (*) na folha.',
    },
    {
        key: 'override_tela', category: 'legal', appliesTo: ALL,
        title: 'Escala escolhida na geração',
        description: 'A opção de escala escolhida na tela de geração vale para aquela folha, exceto para quem tem escala padrão (quando a regra está ligada).',
    },
    {
        key: 'limites_flex', category: 'legal', appliesTo: ALL,
        title: 'Limites legais da compensação',
        basis: 'CLT arts. 59, 66 e 71; CF art. 7º, XIII',
        description: 'Na jornada flexível, o que passa de 10h/dia ou 44h/semana vira extra sem compensação; interjornada menor que 11h e intervalo abaixo do mínimo são sinalizados.',
    },
];

/** Regras fixas no código para matrículas específicas (sem escala explícita). */
export const CODE_RULES: { codes: string[]; title: string; description: string; onlyWithoutConfig: boolean }[] = [
    { codes: ['2', '3'], title: 'Sábado alternado', description: 'Trabalha em sábados alternados.', onlyWithoutConfig: false },
    { codes: ['6'], title: 'Sábado pela manhã', description: 'Jornada de sábado só no período da manhã.', onlyWithoutConfig: false },
    { codes: ['9'], title: 'Seg–sex 08–18 e sáb 08–12', description: 'Aplicada quando não há escala definida.', onlyWithoutConfig: true },
    { codes: ['17'], title: 'Seg–sex 08–12', description: 'Aplicada quando não há escala definida.', onlyWithoutConfig: true },
    { codes: ['19', '20'], title: 'Seg–dom 06:30–15:50', description: 'Aplicada quando não há escala definida.', onlyWithoutConfig: true },
    { codes: ['21'], title: 'Seg–qui e sáb 07–16, sex 07–11', description: 'Aplicada quando não há escala definida.', onlyWithoutConfig: true },
    { codes: ['10', '14', '24', '25', '26', '29', '31', '34', '38'], title: '12x36 forçado', description: 'Sempre 12x36, mesmo com escala cadastrada (10, 26, 31 e 34 no noturno). A carga do dia é cobrada quando há batida.', onlyWithoutConfig: false },
    { codes: ['5', '11', '12', '13', '22', '28', '30'], title: '12x36 por matrícula', description: 'Tratado como 12x36 quando não há escala definida.', onlyWithoutConfig: true },
    { codes: ['32'], title: '3h em dias alternados', description: 'Jornada de 3h (08–11) em dias alternados.', onlyWithoutConfig: false },
];
