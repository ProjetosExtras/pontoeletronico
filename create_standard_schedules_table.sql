-- =====================================================================
-- ESCALA PADRÃO
-- Escalas configuráveis (qualquer horário/revezamento) vinculadas ao
-- funcionário. Quando o funcionário tem escala padrão, o espelho de ponto
-- e os relatórios usam somente ela (validada antes de gerar a folha).
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.standard_schedules (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,

    -- 'semanal': horário por dia da semana
    -- 'ciclo'  : revezamento de N dias (12x36, 24x48, 6x1, 5x1, dia sim/dia não...)
    kind TEXT NOT NULL CHECK (kind IN ('semanal', 'ciclo')),

    -- semanal: { "days": { "0".."6": { "start": "08:00", "end": "17:00", "break_minutes": 60 } } }
    --          (0 = domingo ... 6 = sábado; dia ausente = folga)
    -- ciclo:   { "cycle": [ { "start": "07:00", "end": "19:00", "break_minutes": 60 }, null ],
    --            "anchor_date": "2026-01-01",   -- data em que começa o 1º dia do ciclo
    --            "sunday_off": false }          -- domingo sempre folga (o ciclo continua correndo)
    --          (null = dia de folga no ciclo; saída menor que a entrada = vira a meia-noite;
    --           entrada igual à saída = turno de 24h)
    config JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Tolerância por marcação, em minutos (CLT art. 58 §1º: até 5 min, máximo 10 min/dia)
    tolerance_minutes INTEGER NOT NULL DEFAULT 5 CHECK (tolerance_minutes BETWEEN 0 AND 10),

    -- Jornada "Compensado: horário e dia de trabalho flexível" (opcional)
    -- { "enabled": true, "period": "semanal"|"mensal", "dailyLimitMinutes": 600,
    --   "weeklyLimitMinutes": 2640, "minInterjornadaMinutes": 660,
    --   "hasAgreement": true, "agreementReference": "..." }
    flex JSONB,

    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS standard_schedules_company_idx ON public.standard_schedules(company_id);

-- Atualiza updated_at automaticamente
CREATE OR REPLACE FUNCTION public.set_standard_schedules_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_standard_schedules_updated_at ON public.standard_schedules;
CREATE TRIGGER trg_standard_schedules_updated_at
    BEFORE UPDATE ON public.standard_schedules
    FOR EACH ROW EXECUTE FUNCTION public.set_standard_schedules_updated_at();

-- Segurança (RLS): cada empresa só vê e altera as próprias escalas
ALTER TABLE public.standard_schedules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view standard_schedules of their company" ON public.standard_schedules;
CREATE POLICY "Users can view standard_schedules of their company" ON public.standard_schedules
    FOR SELECT USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can insert standard_schedules to their company" ON public.standard_schedules;
CREATE POLICY "Users can insert standard_schedules to their company" ON public.standard_schedules
    FOR INSERT WITH CHECK (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can update standard_schedules of their company" ON public.standard_schedules;
CREATE POLICY "Users can update standard_schedules of their company" ON public.standard_schedules
    FOR UPDATE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can delete standard_schedules of their company" ON public.standard_schedules;
CREATE POLICY "Users can delete standard_schedules of their company" ON public.standard_schedules
    FOR DELETE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

-- Vínculo do funcionário com a escala padrão
ALTER TABLE public.employees
    ADD COLUMN IF NOT EXISTS standard_schedule_id UUID
    REFERENCES public.standard_schedules(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS employees_standard_schedule_idx ON public.employees(standard_schedule_id);

-- Recarrega o cache do PostgREST para a API enxergar a tabela/coluna nova
NOTIFY pgrst, 'reload schema';
