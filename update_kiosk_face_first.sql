-- =====================================================================
-- TELA DE PONTO: BIOMETRIA FACIAL PRIMEIRO
-- - O funcionário bate o ponto só olhando para a câmera: o rosto é
--   comparado com todos os rostos cadastrados da empresa.
-- - Se a biometria não funcionar, ele bate com matrícula + 3 primeiros
--   dígitos do CPF (sem exigir o rosto).
--
-- Requer create_clockin_kiosk_functions.sql e create_face_biometrics.sql.
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

-- Gravação da batida (uso interno): NSR sequencial e bloqueio de duplicada
CREATE OR REPLACE FUNCTION public.kiosk_insert_punch(p_company_id UUID, p_employee_id UUID, p_type TEXT, p_device TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_nsr BIGINT;
    v_ts TIMESTAMP WITH TIME ZONE := NOW();
BEGIN
    IF p_type NOT IN ('entrada', 'intervalo', 'retorno', 'saida') THEN
        RAISE EXCEPTION 'Tipo de marcação inválido.' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.time_entries
         WHERE employee_id = p_employee_id AND type <> 'abono'
           AND timestamp > v_ts - INTERVAL '1 minute'
    ) THEN
        RAISE EXCEPTION 'Já existe uma marcação há menos de 1 minuto.' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('nsr:' || p_company_id::text));
    SELECT COALESCE(MAX(nsr), 0) + 1 INTO v_nsr FROM public.time_entries WHERE company_id = p_company_id;

    INSERT INTO public.time_entries (company_id, employee_id, type, timestamp, nsr, device_info, is_manual)
    VALUES (p_company_id, p_employee_id, p_type, v_ts, v_nsr, left(p_device, 200), FALSE);

    RETURN jsonb_build_object('ok', true, 'timestamp', v_ts, 'nsr', v_nsr);
END;
$$;

-- Batidas de hoje (uso interno)
CREATE OR REPLACE FUNCTION public.kiosk_today_punches(p_employee_id UUID)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('type', t.type, 'timestamp', t.timestamp) ORDER BY t.timestamp), '[]'::jsonb)
      FROM public.time_entries t
     WHERE t.employee_id = p_employee_id
       AND t.type <> 'abono'
       AND (t.timestamp AT TIME ZONE 'America/Sao_Paulo')::date = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date
$$;

-- Quem é este rosto? (uso interno) Só aceita quando o mais parecido está dentro
-- do limite e bem à frente do segundo, para não confundir duas pessoas.
CREATE OR REPLACE FUNCTION public.kiosk_match_face(p_company_id UUID, p_descriptor FLOAT8[])
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_best_id UUID;
    v_best FLOAT8;
    v_second FLOAT8;
BEGIN
    IF p_descriptor IS NULL OR array_length(p_descriptor, 1) IS DISTINCT FROM 128 THEN
        RETURN NULL;
    END IF;

    WITH d AS (
        SELECT s.employee_id, MIN(public.face_distance(s.descriptor, p_descriptor)) AS dist
          FROM public.employee_face_samples s
         WHERE s.company_id = p_company_id
         GROUP BY s.employee_id
    ), r AS (
        SELECT employee_id, dist, row_number() OVER (ORDER BY dist) AS rn FROM d
    )
    SELECT (SELECT employee_id FROM r WHERE rn = 1),
           (SELECT dist FROM r WHERE rn = 1),
           (SELECT dist FROM r WHERE rn = 2)
      INTO v_best_id, v_best, v_second;

    IF v_best_id IS NULL OR v_best > public.face_match_threshold() THEN
        RETURN NULL;
    END IF;
    IF v_second IS NOT NULL AND v_second - v_best < 0.08 THEN
        RETURN NULL; -- parecido demais com outro funcionário: pede matrícula e CPF
    END IF;
    RETURN v_best_id;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Identificação pelo rosto
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_identify_by_face(p_company_id UUID, p_descriptor FLOAT8[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
    v_name TEXT;
    v_code TEXT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employee_face_samples WHERE company_id = p_company_id) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_enrollments', 'message', 'Nenhuma biometria cadastrada nesta empresa.');
    END IF;
    v_emp_id := public.kiosk_match_face(p_company_id, p_descriptor);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'not_recognized', 'message', 'Rosto não reconhecido.');
    END IF;
    SELECT name, code INTO v_name, v_code FROM public.employees WHERE id = v_emp_id;
    RETURN jsonb_build_object('ok', true, 'name', v_name, 'code', v_code, 'punches', public.kiosk_today_punches(v_emp_id));
END;
$$;

-- ---------------------------------------------------------------------
-- 2. Batida pelo rosto (o rosto é conferido de novo na gravação)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_register_punch_face(p_company_id UUID, p_descriptor FLOAT8[], p_type TEXT, p_device TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
BEGIN
    v_emp_id := public.kiosk_match_face(p_company_id, p_descriptor);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'message', 'Rosto não reconhecido.');
    END IF;
    RETURN public.kiosk_insert_punch(p_company_id, v_emp_id, p_type,
        left(COALESCE(NULLIF(p_device, ''), 'Tela de Ponto Web'), 170) || ' | biometria facial');
END;
$$;

-- ---------------------------------------------------------------------
-- 3. Alternativa: matrícula + 3 primeiros dígitos do CPF (sem rosto)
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
BEGIN
    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false);
    END IF;
    DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = btrim(p_code);
    SELECT name INTO v_name FROM public.employees WHERE id = v_emp_id;
    RETURN jsonb_build_object('ok', true, 'name', v_name, 'punches', public.kiosk_today_punches(v_emp_id));
END;
$$;

DROP FUNCTION IF EXISTS public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT, FLOAT8[]);

CREATE OR REPLACE FUNCTION public.kiosk_register_punch(p_company_id UUID, p_code TEXT, p_cpf3 TEXT, p_type TEXT, p_device TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
BEGIN
    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        -- Sem RAISE para não desfazer a contagem de tentativas erradas
        RETURN jsonb_build_object('ok', false, 'message', 'Matrícula ou CPF não conferem.');
    END IF;
    DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = btrim(p_code);
    RETURN public.kiosk_insert_punch(p_company_id, v_emp_id, p_type,
        left(COALESCE(NULLIF(p_device, ''), 'Tela de Ponto Web'), 170) || ' | matrícula + CPF');
END;
$$;

-- Permissões: a tela de ponto usa a chave pública (anon)
REVOKE ALL ON FUNCTION public.kiosk_insert_punch(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kiosk_today_punches(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kiosk_match_face(UUID, FLOAT8[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_identify_by_face(UUID, FLOAT8[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_register_punch_face(UUID, FLOAT8[], TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_identify_employee(UUID, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
