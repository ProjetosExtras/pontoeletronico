-- =====================================================================
-- FERIADOS
-- Cadastro de feriados por empresa. Aparecem no espelho de ponto e,
-- quando dispensam o expediente, não geram falta.
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.holidays (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    holiday_date DATE NOT NULL,
    name TEXT NOT NULL,

    -- nacional | estadual | municipal | facultativo | empresa
    scope TEXT NOT NULL DEFAULT 'nacional'
        CHECK (scope IN ('nacional', 'estadual', 'municipal', 'facultativo', 'empresa')),

    -- TRUE = repete todo ano no mesmo dia/mês (usa só dia e mês de holiday_date)
    recurring BOOLEAN NOT NULL DEFAULT FALSE,

    -- TRUE = dispensa o expediente (não gera falta). FALSE = só aparece na folha
    -- (ex.: ponto facultativo em que a empresa funciona normalmente)
    day_off BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),

    CONSTRAINT holidays_company_date_name_key UNIQUE (company_id, holiday_date, name)
);

CREATE INDEX IF NOT EXISTS holidays_company_date_idx ON public.holidays(company_id, holiday_date);

CREATE OR REPLACE FUNCTION public.set_holidays_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_holidays_updated_at ON public.holidays;
CREATE TRIGGER trg_holidays_updated_at
    BEFORE UPDATE ON public.holidays
    FOR EACH ROW EXECUTE FUNCTION public.set_holidays_updated_at();

-- Segurança (RLS): cada empresa só vê e altera os próprios feriados
ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view holidays of their company" ON public.holidays;
CREATE POLICY "Users can view holidays of their company" ON public.holidays
    FOR SELECT USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can insert holidays to their company" ON public.holidays;
CREATE POLICY "Users can insert holidays to their company" ON public.holidays
    FOR INSERT WITH CHECK (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can update holidays of their company" ON public.holidays;
CREATE POLICY "Users can update holidays of their company" ON public.holidays
    FOR UPDATE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can delete holidays of their company" ON public.holidays;
CREATE POLICY "Users can delete holidays of their company" ON public.holidays
    FOR DELETE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

NOTIFY pgrst, 'reload schema';
