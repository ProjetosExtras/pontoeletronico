-- =====================================================================
-- REGRAS DO SISTEMA DE PONTO
-- Liga/desliga as regras configuráveis usadas na geração da folha de
-- ponto (espelho, relatório de extras e relatório de atrasos).
-- Uma linha por empresa. Sem linha = todas as regras ligadas (padrão).
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.timesheet_rule_settings (
    company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
    -- Ex.: {"tolerancia": true, "tolerancia_minutos": 5, "feriados": true, ...}
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE OR REPLACE FUNCTION public.set_timesheet_rule_settings_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at = NOW();
    NEW.updated_by = auth.uid();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_timesheet_rule_settings_updated_at ON public.timesheet_rule_settings;
CREATE TRIGGER trg_timesheet_rule_settings_updated_at
    BEFORE INSERT OR UPDATE ON public.timesheet_rule_settings
    FOR EACH ROW EXECUTE FUNCTION public.set_timesheet_rule_settings_updated_at();

-- Segurança (RLS): cada empresa só vê e altera as próprias regras
ALTER TABLE public.timesheet_rule_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view rule settings of their company" ON public.timesheet_rule_settings;
CREATE POLICY "Users can view rule settings of their company" ON public.timesheet_rule_settings
    FOR SELECT USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can insert rule settings to their company" ON public.timesheet_rule_settings;
CREATE POLICY "Users can insert rule settings to their company" ON public.timesheet_rule_settings
    FOR INSERT WITH CHECK (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can update rule settings of their company" ON public.timesheet_rule_settings;
CREATE POLICY "Users can update rule settings of their company" ON public.timesheet_rule_settings
    FOR UPDATE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

NOTIFY pgrst, 'reload schema';
