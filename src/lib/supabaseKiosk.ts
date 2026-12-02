import { createClient } from '@supabase/supabase-js';

// Cliente só para a tela de ponto (/ponto), que não tem login.
// Não usa a sessão do gestor: com `accessToken` o cliente não lê nem renova
// sessão (no celular, uma sessão antiga sendo renovada travava as consultas)
// e envia sempre a chave pública.
const supabaseKiosk = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
    accessToken: async () => null,
});

const TIMEOUT_MS = 15000;

/** Chama uma função do banco com tempo limite, para a tela nunca ficar carregando sem fim. */
export async function kioskRpc<T = unknown>(fn: string, args: Record<string, unknown>, timeoutMs = TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const { data, error } = await supabaseKiosk.rpc(fn, args).abortSignal(controller.signal);
        if (controller.signal.aborted) {
            return { data: null as T | null, error: { code: 'TIMEOUT', message: 'Sem resposta do servidor. Verifique a internet e tente de novo.' } };
        }
        return { data: data as T | null, error };
    } catch (e) {
        const aborted = controller.signal.aborted;
        return {
            data: null as T | null,
            error: {
                code: aborted ? 'TIMEOUT' : 'NETWORK',
                message: aborted
                    ? 'Sem resposta do servidor. Verifique a internet e tente de novo.'
                    : `Falha de conexão: ${e instanceof Error ? e.message : String(e)}`,
            },
        };
    } finally {
        clearTimeout(timer);
    }
}
