-- =====================================================================
-- TELA DE PONTO (/ponto)
-- Funções usadas pela tela pública de registro de ponto:
--   1. kiosk_find_company      -> identifica a empresa pelo CNPJ
--   2. kiosk_identify_employee -> confere matrícula + 3 primeiros dígitos do CPF
--   3. kiosk_register_punch    -> grava a batida (hora do servidor)
--
-- A tela não tem login, então as funções rodam com SECURITY DEFINER e só
-- devolvem o mínimo necessário. Após 5 tentativas erradas de CPF a matrícula
-- fica bloqueada por 15 minutos.
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

-- Controle de tentativas erradas (anti força bruta nos 3 dígitos do CPF)
CREATE TABLE IF NOT EXISTS public.kiosk_attempts (
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    employee_code TEXT NOT NULL,
    failed_count INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMP WITH TIME ZONE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    PRIMARY KEY (company_id, employee_code)
);
-- Só as funções abaixo acessam esta tabela
ALTER TABLE public.kiosk_attempts ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------
-- 1. Empresa pelo CNPJ (aceita com ou sem pontuação)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_find_company(p_cnpj TEXT)
RETURNS TABLE (company_id UUID, company_name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_digits TEXT := regexp_replace(COALESCE(p_cnpj, ''), '\D', '', 'g');
BEGIN
    IF length(v_digits) <> 14 THEN
        RETURN;
    END IF;
    RETURN QUERY
        SELECT c.id, c.name
        FROM public.companies c
        WHERE regexp_replace(c.cnpj, '\D', '', 'g') = v_digits
        LIMIT 1;
END;
$$;

-- ---------------------------------------------------------------------
-- Uso interno: confere matrícula + CPF e controla as tentativas
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_check_employee(p_company_id UUID, p_code TEXT, p_cpf3 TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_code TEXT := btrim(COALESCE(p_code, ''));
    v_cpf3 TEXT := regexp_replace(COALESCE(p_cpf3, ''), '\D', '', 'g');
    v_emp_id UUID;
    v_emp_cpf TEXT;
    v_att public.kiosk_attempts%ROWTYPE;
BEGIN
    IF v_code = '' OR length(v_cpf3) <> 3 THEN
        RAISE EXCEPTION 'Informe a matrícula e os 3 primeiros dígitos do CPF.' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_att FROM public.kiosk_attempts
     WHERE company_id = p_company_id AND employee_code = v_code;
    IF v_att.locked_until IS NOT NULL AND v_att.locked_until > NOW() THEN
        RAISE EXCEPTION 'Muitas tentativas erradas. Tente de novo às %.',
            to_char(v_att.locked_until AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI') USING ERRCODE = 'P0001';
    END IF;

    SELECT e.id, regexp_replace(COALESCE(e.cpf, ''), '\D', '', 'g')
      INTO v_emp_id, v_emp_cpf
      FROM public.employees e
     WHERE e.company_id = p_company_id AND btrim(e.code) = v_code
     LIMIT 1;

    IF v_emp_id IS NULL OR length(v_emp_cpf) < 3 OR left(v_emp_cpf, 3) <> v_cpf3 THEN
        INSERT INTO public.kiosk_attempts AS a (company_id, employee_code, failed_count, locked_until, updated_at)
        VALUES (p_company_id, v_code, 1, NULL, NOW())
        ON CONFLICT (company_id, employee_code) DO UPDATE
           SET failed_count = CASE WHEN a.locked_until IS NOT NULL AND a.locked_until <= NOW() THEN 1 ELSE a.failed_count + 1 END,
               locked_until = CASE
                   WHEN (CASE WHEN a.locked_until IS NOT NULL AND a.locked_until <= NOW() THEN 1 ELSE a.failed_count + 1 END) >= 5
                   THEN NOW() + INTERVAL '15 minutes' ELSE NULL END,
               updated_at = NOW();
        RETURN NULL;
    END IF;

    DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = v_code;
    RETURN v_emp_id;
END;
$$;

-- ---------------------------------------------------------------------
-- 2. Identifica o funcionário e devolve nome + batidas de hoje
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_identify_employee(p_company_id UUID, p_code TEXT, p_cpf3 TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
    v_name TEXT;
    v_punches JSONB;
BEGIN
    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false);
    END IF;

    SELECT name INTO v_name FROM public.employees WHERE id = v_emp_id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('type', t.type, 'timestamp', t.timestamp) ORDER BY t.timestamp), '[]'::jsonb)
      INTO v_punches
      FROM public.time_entries t
     WHERE t.employee_id = v_emp_id
       AND t.type <> 'abono'
       AND (t.timestamp AT TIME ZONE 'America/Sao_Paulo')::date = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

    RETURN jsonb_build_object('ok', true, 'name', v_name, 'punches', v_punches);
END;
$$;

-- ---------------------------------------------------------------------
-- 3. Registra a batida com a hora do servidor
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_register_punch(p_company_id UUID, p_code TEXT, p_cpf3 TEXT, p_type TEXT, p_device TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
    v_nsr BIGINT;
    v_ts TIMESTAMP WITH TIME ZONE := NOW();
BEGIN
    IF p_type NOT IN ('entrada', 'intervalo', 'retorno', 'saida') THEN
        RAISE EXCEPTION 'Tipo de marcação inválido.' USING ERRCODE = 'P0001';
    END IF;

    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        -- Sem RAISE para não desfazer a contagem de tentativas erradas
        RETURN jsonb_build_object('ok', false, 'message', 'Matrícula ou CPF não conferem.');
    END IF;

    -- Evita batida duplicada por clique repetido
    IF EXISTS (
        SELECT 1 FROM public.time_entries
         WHERE employee_id = v_emp_id AND type <> 'abono'
           AND timestamp > v_ts - INTERVAL '1 minute'
    ) THEN
        RAISE EXCEPTION 'Já existe uma marcação há menos de 1 minuto.' USING ERRCODE = 'P0001';
    END IF;

    -- NSR sequencial por empresa (trava para não repetir número)
    PERFORM pg_advisory_xact_lock(hashtext('nsr:' || p_company_id::text));
    SELECT COALESCE(MAX(nsr), 0) + 1 INTO v_nsr FROM public.time_entries WHERE company_id = p_company_id;

    INSERT INTO public.time_entries (company_id, employee_id, type, timestamp, nsr, device_info, is_manual)
    VALUES (p_company_id, v_emp_id, p_type, v_ts, v_nsr, left(COALESCE(NULLIF(p_device, ''), 'Tela de Ponto Web'), 200), FALSE);

    RETURN jsonb_build_object('ok', true, 'timestamp', v_ts, 'nsr', v_nsr);
END;
$$;

-- Permissões: a tela de ponto usa a chave pública (anon)
REVOKE ALL ON FUNCTION public.kiosk_check_employee(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_find_company(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_identify_employee(UUID, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
