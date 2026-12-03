-- =====================================================================
-- BIOMETRIA FACIAL: RECONHECIMENTO MAIS RÍGIDO
-- Evita que o rosto de uma pessoa bata o ponto de outra.
--   - Limite de semelhança: 0,50 -> 0,42 (quanto menor, mais rígido)
--   - Pelo menos 2 das fotos cadastradas da pessoa precisam conferir
--     (antes bastava 1, e uma foto ruim podia "aceitar" qualquer rosto)
--   - O mais parecido precisa estar bem à frente do segundo: 0,08 -> 0,12
-- Se não houver certeza, a tela pede matrícula + CPF.
--
-- Requer update_kiosk_face_first.sql. Rode este script inteiro no
-- SQL Editor do Supabase. A última consulta mostra funcionários com
-- rostos cadastrados muito parecidos (recadastre esses).
-- =====================================================================

-- Limite para considerar o mesmo rosto (padrão da face-api é 0,6)
CREATE OR REPLACE FUNCTION public.face_match_threshold()
RETURNS FLOAT8 LANGUAGE sql IMMUTABLE AS $$ SELECT 0.42::float8 $$;

-- Quem é este rosto? (uso interno)
CREATE OR REPLACE FUNCTION public.kiosk_match_face(p_company_id UUID, p_descriptor FLOAT8[])
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_limit FLOAT8 := public.face_match_threshold();
    v_best_id UUID;
    v_best FLOAT8;
    v_best_hits INT;
    v_best_total INT;
    v_second FLOAT8;
BEGIN
    IF p_descriptor IS NULL OR array_length(p_descriptor, 1) IS DISTINCT FROM 128 THEN
        RETURN NULL;
    END IF;

    WITH s AS (
        SELECT employee_id, public.face_distance(descriptor, p_descriptor) AS dist
          FROM public.employee_face_samples
         WHERE company_id = p_company_id
    ), d AS (
        SELECT employee_id,
               MIN(dist) AS best,
               COUNT(*) FILTER (WHERE dist <= v_limit + 0.03) AS hits,
               COUNT(*) AS total
          FROM s
         GROUP BY employee_id
    ), r AS (
        SELECT d.*, row_number() OVER (ORDER BY best) AS rn FROM d
    )
    SELECT (SELECT employee_id FROM r WHERE rn = 1),
           (SELECT best FROM r WHERE rn = 1),
           (SELECT hits FROM r WHERE rn = 1),
           (SELECT total FROM r WHERE rn = 1),
           (SELECT best FROM r WHERE rn = 2)
      INTO v_best_id, v_best, v_best_hits, v_best_total, v_second;

    IF v_best_id IS NULL OR v_best > v_limit THEN
        RETURN NULL;
    END IF;
    -- Pelo menos 2 fotos da pessoa conferem (ou todas, se ela tiver só 1)
    IF v_best_hits < LEAST(2, v_best_total) THEN
        RETURN NULL;
    END IF;
    -- Parecido demais com outro funcionário: pede matrícula e CPF
    IF v_second IS NOT NULL AND v_second - v_best < 0.12 THEN
        RETURN NULL;
    END IF;
    RETURN v_best_id;
END;
$$;

REVOKE ALL ON FUNCTION public.kiosk_match_face(UUID, FLOAT8[]) FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- Diagnóstico: funcionários de uma mesma empresa com rostos parecidos.
-- Diferença abaixo de 0,55 = risco de confusão; recadastre os dois
-- com boa luz, de frente, sem boné/óculos escuros.
-- ---------------------------------------------------------------------
SELECT e1.code AS matricula_1, e1.name AS funcionario_1,
       e2.code AS matricula_2, e2.name AS funcionario_2,
       round(MIN(public.face_distance(a.descriptor, b.descriptor))::numeric, 3) AS diferenca
  FROM public.employee_face_samples a
  JOIN public.employee_face_samples b
    ON a.company_id = b.company_id AND a.employee_id < b.employee_id
  JOIN public.employees e1 ON e1.id = a.employee_id
  JOIN public.employees e2 ON e2.id = b.employee_id
 GROUP BY e1.code, e1.name, e2.code, e2.name
HAVING MIN(public.face_distance(a.descriptor, b.descriptor)) < 0.55
 ORDER BY diferenca;
