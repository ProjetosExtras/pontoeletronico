-- =====================================================================
-- BIOMETRIA FACIAL
-- - Cadastro das amostras faciais de cada funcionário (área do gestor)
-- - Verificação facial na tela de ponto (/ponto) depois do CPF
--
-- Guarda só o "descritor" do rosto (128 números calculados no navegador),
-- não a foto. Biometria é dado pessoal sensível (LGPD art. 5º, II e art. 11):
-- o cadastro exige confirmação do consentimento do funcionário.
--
-- Requer create_clockin_kiosk_functions.sql já executado.
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.employee_face_samples (
    id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
    descriptor FLOAT8[] NOT NULL CHECK (array_length(descriptor, 1) = 128),
    consent_confirmed BOOLEAN NOT NULL DEFAULT FALSE CHECK (consent_confirmed),
    created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS employee_face_samples_emp_idx ON public.employee_face_samples(employee_id);

ALTER TABLE public.employee_face_samples ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view face samples of their company" ON public.employee_face_samples;
CREATE POLICY "Users can view face samples of their company" ON public.employee_face_samples
    FOR SELECT USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Users can insert face samples to their company" ON public.employee_face_samples;
CREATE POLICY "Users can insert face samples to their company" ON public.employee_face_samples
    FOR INSERT WITH CHECK (
        company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid())
        AND EXISTS (SELECT 1 FROM public.employees e WHERE e.id = employee_id AND e.company_id = employee_face_samples.company_id)
    );

DROP POLICY IF EXISTS "Users can delete face samples of their company" ON public.employee_face_samples;
CREATE POLICY "Users can delete face samples of their company" ON public.employee_face_samples
    FOR DELETE USING (company_id = (SELECT company_id FROM public.profiles WHERE id = auth.uid()));

-- Distância euclidiana entre dois descritores (quanto menor, mais parecido)
CREATE OR REPLACE FUNCTION public.face_distance(a FLOAT8[], b FLOAT8[])
RETURNS FLOAT8
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
    SELECT sqrt(sum((x - y) * (x - y))) FROM unnest(a, b) AS t(x, y)
$$;

-- Limite para considerar o mesmo rosto (padrão da face-api é 0,6; aqui mais rígido)
CREATE OR REPLACE FUNCTION public.face_match_threshold()
RETURNS FLOAT8 LANGUAGE sql IMMUTABLE AS $$ SELECT 0.5::float8 $$;

-- ---------------------------------------------------------------------
-- Tentativas erradas (CPF ou rosto): 5 erros bloqueiam por 15 minutos
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_register_failure(p_company_id UUID, p_code TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.kiosk_attempts AS a (company_id, employee_code, failed_count, locked_until, updated_at)
    VALUES (p_company_id, btrim(p_code), 1, NULL, NOW())
    ON CONFLICT (company_id, employee_code) DO UPDATE
       SET failed_count = CASE WHEN a.locked_until IS NOT NULL AND a.locked_until <= NOW() THEN 1 ELSE a.failed_count + 1 END,
           locked_until = CASE
               WHEN (CASE WHEN a.locked_until IS NOT NULL AND a.locked_until <= NOW() THEN 1 ELSE a.failed_count + 1 END) >= 5
               THEN NOW() + INTERVAL '15 minutes' ELSE NULL END,
           updated_at = NOW();
END;
$$;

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
        PERFORM public.kiosk_register_failure(p_company_id, v_code);
        RETURN NULL;
    END IF;
    RETURN v_emp_id;
END;
$$;

-- Confere o rosto com as amostras cadastradas. NULL = funcionário sem biometria.
CREATE OR REPLACE FUNCTION public.kiosk_face_matches(p_employee_id UUID, p_descriptor FLOAT8[])
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_best FLOAT8;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.employee_face_samples WHERE employee_id = p_employee_id) THEN
        RETURN NULL;
    END IF;
    IF p_descriptor IS NULL OR array_length(p_descriptor, 1) IS DISTINCT FROM 128 THEN
        RETURN FALSE;
    END IF;
    SELECT MIN(public.face_distance(s.descriptor, p_descriptor)) INTO v_best
      FROM public.employee_face_samples s
     WHERE s.employee_id = p_employee_id;
    RETURN v_best IS NOT NULL AND v_best <= public.face_match_threshold();
END;
$$;

-- ---------------------------------------------------------------------
-- Identificação (agora informa se o funcionário tem biometria)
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
    v_face BOOLEAN;
BEGIN
    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false);
    END IF;

    SELECT name INTO v_name FROM public.employees WHERE id = v_emp_id;
    v_face := EXISTS (SELECT 1 FROM public.employee_face_samples WHERE employee_id = v_emp_id);
    -- Sem biometria o CPF basta; com biometria o contador só zera quando o rosto confere
    IF NOT v_face THEN
        DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = btrim(p_code);
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('type', t.type, 'timestamp', t.timestamp) ORDER BY t.timestamp), '[]'::jsonb)
      INTO v_punches
      FROM public.time_entries t
     WHERE t.employee_id = v_emp_id
       AND t.type <> 'abono'
       AND (t.timestamp AT TIME ZONE 'America/Sao_Paulo')::date = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

    -- O nome só é liberado depois da verificação facial (quando houver biometria)
    RETURN jsonb_build_object(
        'ok', true,
        'face_enrolled', v_face,
        'name', CASE WHEN v_face THEN NULL ELSE v_name END,
        'punches', CASE WHEN v_face THEN '[]'::jsonb ELSE v_punches END
    );
END;
$$;

-- ---------------------------------------------------------------------
-- Verificação facial (passo seguinte ao CPF)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.kiosk_verify_face(p_company_id UUID, p_code TEXT, p_cpf3 TEXT, p_descriptor FLOAT8[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
    v_match BOOLEAN;
    v_name TEXT;
    v_punches JSONB;
BEGIN
    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'message', 'Matrícula ou CPF não conferem.');
    END IF;

    v_match := public.kiosk_face_matches(v_emp_id, p_descriptor);
    IF v_match IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'message', 'Biometria facial não cadastrada.');
    END IF;
    IF NOT v_match THEN
        PERFORM public.kiosk_register_failure(p_company_id, p_code);
        RETURN jsonb_build_object('ok', false, 'message', 'Rosto não reconhecido.');
    END IF;

    DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = btrim(p_code);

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
-- Registro da batida: exige o rosto de quem tem biometria cadastrada
-- ---------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.kiosk_register_punch(
    p_company_id UUID, p_code TEXT, p_cpf3 TEXT, p_type TEXT,
    p_device TEXT DEFAULT NULL, p_descriptor FLOAT8[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_emp_id UUID;
    v_match BOOLEAN;
    v_nsr BIGINT;
    v_ts TIMESTAMP WITH TIME ZONE := NOW();
    v_device TEXT;
BEGIN
    IF p_type NOT IN ('entrada', 'intervalo', 'retorno', 'saida') THEN
        RAISE EXCEPTION 'Tipo de marcação inválido.' USING ERRCODE = 'P0001';
    END IF;

    v_emp_id := public.kiosk_check_employee(p_company_id, p_code, p_cpf3);
    IF v_emp_id IS NULL THEN
        -- Sem RAISE para não desfazer a contagem de tentativas erradas
        RETURN jsonb_build_object('ok', false, 'message', 'Matrícula ou CPF não conferem.');
    END IF;

    v_match := public.kiosk_face_matches(v_emp_id, p_descriptor);
    IF v_match = FALSE THEN
        PERFORM public.kiosk_register_failure(p_company_id, p_code);
        RETURN jsonb_build_object('ok', false, 'message', 'Rosto não reconhecido.');
    END IF;
    DELETE FROM public.kiosk_attempts WHERE company_id = p_company_id AND employee_code = btrim(p_code);

    -- Evita batida duplicada por clique repetido
    IF EXISTS (
        SELECT 1 FROM public.time_entries
         WHERE employee_id = v_emp_id AND type <> 'abono'
           AND timestamp > v_ts - INTERVAL '1 minute'
    ) THEN
        RAISE EXCEPTION 'Já existe uma marcação há menos de 1 minuto.' USING ERRCODE = 'P0001';
    END IF;

    v_device := left(COALESCE(NULLIF(p_device, ''), 'Tela de Ponto Web'), 170)
        || CASE WHEN v_match THEN ' | biometria facial' ELSE ' | sem biometria' END;

    -- NSR sequencial por empresa (trava para não repetir número)
    PERFORM pg_advisory_xact_lock(hashtext('nsr:' || p_company_id::text));
    SELECT COALESCE(MAX(nsr), 0) + 1 INTO v_nsr FROM public.time_entries WHERE company_id = p_company_id;

    INSERT INTO public.time_entries (company_id, employee_id, type, timestamp, nsr, device_info, is_manual)
    VALUES (p_company_id, v_emp_id, p_type, v_ts, v_nsr, v_device, FALSE);

    RETURN jsonb_build_object('ok', true, 'timestamp', v_ts, 'nsr', v_nsr, 'face', COALESCE(v_match, FALSE));
END;
$$;

-- Permissões: a tela de ponto usa a chave pública (anon)
REVOKE ALL ON FUNCTION public.kiosk_register_failure(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kiosk_check_employee(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.kiosk_face_matches(UUID, FLOAT8[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_identify_employee(UUID, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_verify_face(UUID, TEXT, TEXT, FLOAT8[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kiosk_register_punch(UUID, TEXT, TEXT, TEXT, TEXT, FLOAT8[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
