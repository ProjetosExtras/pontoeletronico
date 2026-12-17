-- =====================================================================
-- VIGÊNCIA DO VÍNCULO FUNCIONÁRIO x ESCALA PADRÃO
-- Guarda as escalas padrão em que o funcionário esteve antes da atual.
-- Cada item: { "schedule_id": "<uuid>", "valid_until": "yyyy-MM-dd" }
-- (o funcionário seguiu essa escala até valid_until, inclusive).
-- A escala atual (standard_schedule_id) vale a partir do dia seguinte
-- ao último item.
--
-- Rode este script inteiro no SQL Editor do Supabase.
-- =====================================================================

ALTER TABLE public.employees
    ADD COLUMN IF NOT EXISTS standard_schedule_history JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Recarrega o cache do PostgREST para a API enxergar a coluna nova
NOTIFY pgrst, 'reload schema';
