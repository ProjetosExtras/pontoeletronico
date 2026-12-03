-- =====================================================================
-- CLASSIFICAÇÃO MANUAL DE DIAS (folga / falta)
-- Usada pela regra "Flexibilização dos dias de trabalho": o dia previsto na
-- escala e não trabalhado não vira falta sozinho; fica "a classificar" até
-- ser marcado aqui como folga ou falta.
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.day_classifications (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('folga', 'falta')),
    note TEXT,
    created_by UUID DEFAULT auth.uid(),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),

    CONSTRAINT day_classifications_employee_day_key UNIQUE (employee_id, day)
);

CREATE INDEX IF NOT EXISTS day_classifications_company_day_idx ON public.day_classifications(company_id, day);

CREATE OR REPLACE FUNCTION public.set_day_classifications_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_day_classifications_updated_at ON public.day_classifications;
CREATE TRIGGER trg_day_classifications_updated_at
    BEFORE UPDATE ON public.day_classifications
    FOR EACH ROW EXECUTE FUNCTION public.set_day_classifications_updated_at();

-- Segurança (RLS): cada empresa só vê e altera as próprias classificações
ALTER TABLE public.day_classifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view day classifications of their company" ON public.day_classifications;
CREATE POLICY "Users can view day classifications of their company" ON public.day_classifications
    FOR SELECT USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can insert day classifications to their company" ON public.day_classifications;
CREATE POLICY "Users can insert day classifications to their company" ON public.day_classifications
    FOR INSERT WITH CHECK (
        company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid())
        AND employee_id IN (SELECT id FROM public.employees WHERE company_id = day_classifications.company_id)
    );

DROP POLICY IF EXISTS "Users can update day classifications of their company" ON public.day_classifications;
CREATE POLICY "Users can update day classifications of their company" ON public.day_classifications
    FOR UPDATE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()))
    WITH CHECK (
        company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid())
        AND employee_id IN (SELECT id FROM public.employees WHERE company_id = day_classifications.company_id)
    );

DROP POLICY IF EXISTS "Users can delete day classifications of their company" ON public.day_classifications;
CREATE POLICY "Users can delete day classifications of their company" ON public.day_classifications
    FOR DELETE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

-- ---------------------------------------------------------------------
-- Regras antigas: troca "compensacao_flexivel" e "tolerancia_minutos" pela
-- nova regra "flexibilizacao_dias" (começa DESLIGADA; ligue na tela Regras).
-- A tolerância passa a ser sempre a da CLT (5 min por marcação, 10 no dia).
-- ---------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.timesheet_rule_settings') IS NOT NULL THEN
        UPDATE public.timesheet_rule_settings
        SET settings = (settings - 'compensacao_flexivel' - 'tolerancia_minutos')
                       || jsonb_build_object('flexibilizacao_dias', COALESCE((settings->>'flexibilizacao_dias')::boolean, false));
    END IF;
    -- Compensação flexível deixou de existir nas escalas padrão
    IF to_regclass('public.standard_schedules') IS NOT NULL THEN
        UPDATE public.standard_schedules SET flex = NULL, tolerance_minutes = 5;
    END IF;
END $$;

-- Escalas semanais antigas: tira a configuração "flex" do horário
UPDATE public.work_shifts
SET schedule_json = schedule_json - 'flex'
WHERE schedule_json ? 'flex';
