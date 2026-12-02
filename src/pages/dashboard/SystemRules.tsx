import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { HelpTip, Tip } from "@/components/dashboard/HelpTip";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { CheckCircle2, CircleSlash, Loader2, RefreshCw, Save, ShieldCheck } from "lucide-react";
import {
  CODE_RULES,
  RULE_CATALOG,
  RULE_DEFAULTS,
  RULES_TABLE,
  normalizeRuleSettings,
  type RuleInfo,
  type RuleSettings,
  type ToggleRuleKey,
} from "@/utils/timesheetRules";

type Emp = {
  id: string;
  name: string;
  code: string | null;
  shift_type: string | null;
  work_shift_id: string | null;
  standard_schedule_id: string | null;
  work_shifts: { type: string | null; schedule_json: unknown } | null;
};

type Usage = {
  employees: Emp[];
  holidaysThisYear: number | null; // null = tabela não existe
  stdSchedules: { id: string; active: boolean; tolerance_minutes: number; flex: { enabled?: boolean } | null }[] | null;
  flexShifts: number;
};

const isMissingTable = (error: { code?: string; message?: string } | null, table: string) =>
  !!error && (error.code === "42P01" || error.code === "PGRST205" || new RegExp(table).test(error.message || ""));

const plural = (n: number, s: string, p: string) => `${n} ${n === 1 ? s : p}`;

/** Situação de uma regra configurável na geração da folha, a partir das configurações e dos dados. */
function ruleCheck(key: ToggleRuleKey, s: RuleSettings, u: Usage): { inUse: boolean; detail: string } {
  const linked = u.employees.filter((e) => e.standard_schedule_id);
  const stdActive = (u.stdSchedules || []).filter((x) => x.active);
  switch (key) {
    case "tolerancia": {
      const own = stdActive.filter((x) => x.tolerance_minutes !== s.tolerancia_minutos).length;
      return {
        inUse: s.tolerancia_minutos > 0 || stdActive.some((x) => x.tolerance_minutes > 0),
        detail: `${s.tolerancia_minutos} min por marcação, até ${s.tolerancia_minutos * 2} min no dia${own ? `. ${plural(own, "escala padrão usa", "escalas padrão usam")} tolerância própria` : ""}.`,
      };
    }
    case "feriados":
      if (u.holidaysThisYear === null) return { inUse: false, detail: "Tabela de feriados não criada (rode create_holidays_table.sql)." };
      return {
        inUse: u.holidaysThisYear > 0,
        detail: u.holidaysThisYear > 0
          ? `${plural(u.holidaysThisYear, "feriado cadastrado", "feriados cadastrados")} em ${new Date().getFullYear()}.`
          : `Nenhum feriado cadastrado em ${new Date().getFullYear()}.`,
      };
    case "escala_padrao":
      if (u.stdSchedules === null) return { inUse: false, detail: "Tabela de escalas padrão não criada." };
      return {
        inUse: linked.length > 0,
        detail: `${plural(stdActive.length, "escala ativa", "escalas ativas")}, ${plural(linked.length, "funcionário vinculado", "funcionários vinculados")}.`,
      };
    case "compensacao_flexivel": {
      const stdFlex = stdActive.filter((x) => x.flex?.enabled);
      const empFlex = linked.filter((e) => stdFlex.some((x) => x.id === e.standard_schedule_id)).length;
      const total = stdFlex.length + u.flexShifts;
      return {
        inUse: total > 0,
        detail: total > 0
          ? `${plural(stdFlex.length, "escala padrão", "escalas padrão")} e ${plural(u.flexShifts, "escala", "escalas")} com jornada flexível (${plural(empFlex, "funcionário", "funcionários")} pela escala padrão).`
          : "Nenhuma escala com jornada flexível.",
      };
    }
    case "deteccao_12x36": {
      const loose = u.employees.filter((e) => !e.standard_schedule_id && !e.work_shift_id && (!e.shift_type || e.shift_type === "auto"));
      return {
        inUse: loose.length > 0,
        detail: loose.length > 0
          ? `${plural(loose.length, "funcionário sem escala definida pode", "funcionários sem escala definida podem")} ser reconhecidos como 12x36 pelas batidas.`
          : "Todos os funcionários têm escala definida; a detecção não é usada.",
      };
    }
    case "intervalo_pre_assinalado": {
      const n = u.employees.filter((e) => (e.shift_type || "").startsWith("12x36") || e.work_shifts?.type === "12x36").length;
      return {
        inUse: n > 0,
        detail: `${plural(n, "funcionário cadastrado", "funcionários cadastrados")} em 12x36 (fora os reconhecidos pela matrícula ou pelas batidas).`,
      };
    }
  }
}

function StatusBadge({ on, inUse, fixed }: { on: boolean; inUse?: boolean; fixed?: boolean }) {
  if (!on) {
    return (
      <Badge variant="outline" className="gap-1 border-red-300 text-red-700 dark:text-red-400">
        <CircleSlash className="h-3 w-3" /> Desligada
      </Badge>
    );
  }
  if (inUse === false) {
    return (
      <Tip text="A regra está ligada, mas hoje nenhum funcionário ou cadastro faz ela ter efeito na folha.">
        <span className="inline-flex">
          <Badge variant="outline" className="gap-1 border-amber-300 text-amber-700 dark:text-amber-400">
            <CheckCircle2 className="h-3 w-3" /> Ligada · sem uso
          </Badge>
        </span>
      </Tip>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 border-green-300 text-green-700 dark:text-green-400">
      <CheckCircle2 className="h-3 w-3" /> {fixed ? "Ativa (fixa)" : "Ativa"}
    </Badge>
  );
}

function AppliesTo({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((i) => (
        <Badge key={i} variant="secondary" className="text-[10px] font-normal">{i}</Badge>
      ))}
    </div>
  );
}

export default function SystemRules() {
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [saved, setSaved] = useState<RuleSettings>(RULE_DEFAULTS);
  const [draft, setDraft] = useState<RuleSettings>(RULE_DEFAULTS);
  const [missingTable, setMissingTable] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  async function load() {
    setLoading(true);
    try {
      let cid = companyId;
      if (!cid) {
        const { data: { user } } = await supabase.auth.getUser();
        const { data: profile } = await supabase.from("profiles").select("company_id").eq("id", user?.id).single();
        cid = profile?.company_id || null;
        setCompanyId(cid);
      }
      if (!cid) throw new Error("Empresa não encontrada");

      const year = new Date().getFullYear();
      const [rulesRes, empRes, holRes, stdRes, shiftRes] = await Promise.all([
        supabase.from(RULES_TABLE).select("settings").eq("company_id", cid).maybeSingle(),
        supabase.from("employees").select("id, name, code, shift_type, work_shift_id, standard_schedule_id, work_shifts(type, schedule_json)").eq("company_id", cid).order("name"),
        supabase.from("holidays").select("id, holiday_date, recurring").eq("company_id", cid),
        supabase.from("standard_schedules").select("id, active, tolerance_minutes, flex").eq("company_id", cid),
        supabase.from("work_shifts").select("id, schedule_json").eq("company_id", cid),
      ]);

      const missing = isMissingTable(rulesRes.error, RULES_TABLE);
      setMissingTable(missing);
      const s = missing ? { ...RULE_DEFAULTS } : normalizeRuleSettings(rulesRes.data?.settings);
      setSaved(s);
      setDraft(s);

      const holidays = holRes.error
        ? null
        : (holRes.data || []).filter((h: { holiday_date: string; recurring: boolean }) => h.recurring || h.holiday_date.startsWith(String(year))).length;
      const flexShifts = (shiftRes.data || []).filter((w: { schedule_json: unknown }) => {
        const j = w.schedule_json as { flex?: { enabled?: boolean } } | null;
        return !!j?.flex?.enabled;
      }).length;

      setUsage({
        employees: (empRes.data || []) as unknown as Emp[],
        holidaysThisYear: holidays,
        stdSchedules: stdRes.error ? null : (stdRes.data as Usage["stdSchedules"]),
        flexShifts,
      });
      setCheckedAt(new Date());
    } catch (error: unknown) {
      toast.error("Erro ao verificar as regras: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);

  async function save() {
    if (!companyId) return;
    setSaving(true);
    try {
      const { error } = await supabase.from(RULES_TABLE).upsert({ company_id: companyId, settings: draft }, { onConflict: "company_id" });
      if (error) throw error;
      setSaved(draft);
      toast.success("Regras salvas. Valem para as próximas folhas geradas.");
    } catch (error: unknown) {
      toast.error("Erro ao salvar: " + String((error as { message?: string })?.message || error));
    } finally {
      setSaving(false);
    }
  }

  const configurable = RULE_CATALOG.filter((r) => r.category === "configuravel");
  const legal = RULE_CATALOG.filter((r) => r.category === "legal");

  const codeRows = useMemo(() => {
    const emps = usage?.employees || [];
    return CODE_RULES.map((r) => {
      const hits = emps.filter((e) => r.codes.includes(String(e.code || "").trim()));
      const overridden = hits.filter((e) => saved.escala_padrao && e.standard_schedule_id);
      const explicit = hits.filter((e) => !overridden.includes(e) && r.onlyWithoutConfig && (e.work_shift_id || (e.shift_type && e.shift_type !== "auto")));
      const applied = hits.filter((e) => !overridden.includes(e) && !explicit.includes(e));
      return { ...r, hits, overridden, explicit, applied };
    });
  }, [usage, saved.escala_padrao]);

  const activeCount = configurable.filter((r) => saved[r.toggle!]).length;

  return (
    <DashboardLayout>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" />
          <h2 className="text-2xl font-bold tracking-tight">Regras do Sistema</h2>
          <HelpTip side="right" text="Regras usadas ao gerar a folha de ponto (espelho), o relatório de horas extras e o de atrasos. Aqui você vê quais estão ativas e liga ou desliga as configuráveis." />
        </div>
        <div className="flex gap-2">
          <Tip text="Consulta de novo as configurações e os cadastros (funcionários, escalas e feriados) para atualizar a situação de cada regra.">
            <Button variant="outline" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
              Verificar agora
            </Button>
          </Tip>
          <Tip text={missingTable ? "Rode create_timesheet_rules_table.sql no Supabase para poder salvar." : "Grava as regras. Vale para as próximas folhas geradas; as já geradas não mudam."}>
            <span>
              <Button onClick={save} disabled={!dirty || saving || missingTable}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                Salvar alterações
              </Button>
            </span>
          </Tip>
        </div>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        {loading && !checkedAt
          ? "Verificando..."
          : `${activeCount} de ${configurable.length} regras configuráveis ligadas, ${legal.length} regras fixas sempre ativas.${checkedAt ? ` Verificado às ${checkedAt.toLocaleTimeString("pt-BR")}.` : ""}`}
      </p>

      {missingTable && (
        <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          A tabela de regras ainda não existe no banco, então todas as regras configuráveis estão <strong>ligadas</strong> (padrão).
          Para poder ligar e desligar, rode o arquivo <code>create_timesheet_rules_table.sql</code> no SQL Editor do Supabase.
        </div>
      )}

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">Regras configuráveis</CardTitle>
          <CardDescription>Podem ser ligadas ou desligadas. A mudança vale para todas as folhas geradas depois de salvar.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {configurable.map((r) => {
            const key = r.toggle!;
            const check = usage ? ruleCheck(key, saved, usage) : null;
            return (
              <div key={r.key} className="rounded-md border p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{r.title}</span>
                      {r.basis && <span className="text-xs text-muted-foreground">({r.basis})</span>}
                      <StatusBadge on={saved[key]} inUse={check?.inUse} />
                      {draft[key] !== saved[key] && <Badge variant="secondary" className="text-[10px]">não salvo</Badge>}
                    </div>
                    <p className="text-sm text-muted-foreground">{r.description}</p>
                    {check && saved[key] && <p className="text-xs">{check.detail}</p>}
                    <AppliesTo items={r.appliesTo} />
                  </div>
                  <div className="flex items-center gap-3">
                    {key === "tolerancia" && (
                      <div className="flex items-center gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={10}
                          className="h-8 w-16"
                          value={draft.tolerancia_minutos}
                          disabled={!draft.tolerancia || missingTable}
                          onChange={(e) => setDraft({ ...draft, tolerancia_minutos: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })}
                        />
                        <span className="text-xs text-muted-foreground">min</span>
                        <HelpTip text="Tolerância por marcação para quem não tem escala padrão (a CLT permite até 5 min por marcação e 10 min no dia). Quem tem escala padrão usa a tolerância da própria escala." />
                      </div>
                    )}
                    <Tip text={missingTable ? "Crie a tabela de regras para poder alterar." : saved[key] ? "Desligar esta regra" : "Ligar esta regra"}>
                      <span>
                        <Switch
                          checked={draft[key]}
                          disabled={missingTable}
                          onCheckedChange={(v) => setDraft({ ...draft, [key]: v })}
                          aria-label={r.title}
                        />
                      </span>
                    </Tip>
                  </div>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-lg">Regras fixas (impostas)</CardTitle>
          <CardDescription>Aplicadas sempre na geração da folha, por exigência legal ou do próprio cálculo. Não podem ser desligadas.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          {legal.map((r: RuleInfo) => (
            <div key={r.key} className="rounded-md border p-3 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.title}</span>
                <StatusBadge on fixed />
              </div>
              {r.basis && <p className="text-xs text-muted-foreground">{r.basis}</p>}
              <p className="text-sm text-muted-foreground">{r.description}</p>
              <AppliesTo items={r.appliesTo} />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            Regras por matrícula
            <HelpTip text="Ajustes feitos no código para funcionários específicos, pelo código (matrícula). Para trocar, vincule o funcionário a uma escala padrão: ela prevalece sobre estas regras." />
          </CardTitle>
          <CardDescription>Fixas no sistema. Mostra quem é afetado hoje.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {codeRows.map((r) => (
            <div key={r.title} className="rounded-md border p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.title}</span>
                <span className="text-xs text-muted-foreground">cód. {r.codes.join(", ")}</span>
                {r.applied.length > 0
                  ? <StatusBadge on fixed />
                  : <Badge variant="outline" className="text-muted-foreground">Sem efeito hoje</Badge>}
              </div>
              <p className="text-muted-foreground">{r.description}</p>
              {r.applied.length > 0 && <p className="text-xs mt-1"><strong>Aplicada a:</strong> {r.applied.map((e) => `${e.code} - ${e.name}`).join("; ")}</p>}
              {r.overridden.length > 0 && <p className="text-xs mt-1 text-muted-foreground">Substituída pela escala padrão: {r.overridden.map((e) => `${e.code} - ${e.name}`).join("; ")}</p>}
              {r.explicit.length > 0 && <p className="text-xs mt-1 text-muted-foreground">Não se aplica (tem escala cadastrada): {r.explicit.map((e) => `${e.code} - ${e.name}`).join("; ")}</p>}
            </div>
          ))}
        </CardContent>
      </Card>
    </DashboardLayout>
  );
}
