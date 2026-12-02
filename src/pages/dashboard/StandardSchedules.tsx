import { HelpTip } from "@/components/dashboard/HelpTip";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import { Loader2, Pencil, Plus, Trash2, Users, AlertTriangle, CheckCircle2, Minus } from "lucide-react";
import {
  PRESETS,
  WEEK_DAYS,
  describeSchedule,
  dayPlanOf,
  fmtMin,
  validateStandardSchedule,
  type StandardSchedule,
  type StdDay,
  type StdKind,
} from "@/utils/standardSchedule";
import { FLEX_DEFAULTS, type FlexConfig } from "@/utils/flexibleCompensation";

type EmployeeRow = {
  id: string;
  name: string;
  code?: string | null;
  standard_schedule_id?: string | null;
};

const DEFAULT_DAY: StdDay = { start: "08:00", end: "17:00", break_minutes: 60 };

const emptySchedule = (): StandardSchedule => ({
  id: "",
  name: "",
  description: "",
  kind: "semanal",
  config: { days: { "1": { ...DEFAULT_DAY }, "2": { ...DEFAULT_DAY }, "3": { ...DEFAULT_DAY }, "4": { ...DEFAULT_DAY }, "5": { ...DEFAULT_DAY } } },
  tolerance_minutes: 5,
  flex: null,
  active: true,
});

const todayIso = () => new Date().toISOString().slice(0, 10);

function DayEditor({ value, onChange }: { value: StdDay; onChange: (d: StdDay) => void }) {
  const plan = dayPlanOf(value);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input type="time" className="w-[6.5rem] h-8" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} aria-label="Entrada" />
      <span className="text-xs text-muted-foreground">até</span>
      <Input type="time" className="w-[6.5rem] h-8" value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} aria-label="Saída" />
      <span className="text-xs text-muted-foreground">intervalo</span>
      <Input
        type="number"
        min={0}
        max={240}
        step={5}
        className="w-20 h-8"
        value={value.break_minutes}
        onChange={(e) => onChange({ ...value, break_minutes: Math.max(0, Number(e.target.value) || 0) })}
        aria-label="Intervalo em minutos"
      />
      <span className="text-xs text-muted-foreground">min</span>
      <span className="text-xs font-medium tabular-nums ml-1">
        = {fmtMin(plan.expectedMinutes)}
        {plan.crossesMidnight && <span className="text-muted-foreground font-normal"> (vira o dia)</span>}
      </span>
    </div>
  );
}

function ScheduleDialog({
  open,
  onOpenChange,
  initial,
  companyId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial: StandardSchedule | null;
  companyId: string | null;
  onSaved: () => void;
}) {
  const [s, setS] = useState<StandardSchedule>(emptySchedule());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setS(initial ? JSON.parse(JSON.stringify(initial)) : emptySchedule());
  }, [open, initial]);

  const validation = useMemo(() => validateStandardSchedule(s), [s]);
  const flex: FlexConfig = { ...FLEX_DEFAULTS, ...(s.flex || {}) };
  const setFlex = (patch: Partial<FlexConfig>) => setS((p) => ({ ...p, flex: { ...FLEX_DEFAULTS, ...(p.flex || {}), ...patch } }));

  const applyPreset = (idx: number) => {
    const preset = PRESETS[idx];
    const config = preset.config();
    if (preset.kind === "ciclo") config.anchor_date = s.config.anchor_date || todayIso();
    setS((p) => ({ ...p, kind: preset.kind, config, name: p.name || preset.label }));
  };

  const setKind = (kind: StdKind) => {
    setS((p) => ({
      ...p,
      kind,
      config: kind === "semanal" ? emptySchedule().config : { cycle: [{ start: "07:00", end: "19:00", break_minutes: 60 }, null], anchor_date: todayIso(), sunday_off: false },
    }));
  };

  const setWeekDay = (id: string, d: StdDay | null) =>
    setS((p) => {
      const days = { ...(p.config.days || {}) };
      if (d) days[id] = d;
      else delete days[id];
      return { ...p, config: { ...p.config, days } };
    });

  const setCycleDay = (i: number, d: StdDay | null) =>
    setS((p) => {
      const cycle = [...(p.config.cycle || [])];
      cycle[i] = d;
      return { ...p, config: { ...p.config, cycle } };
    });

  const resizeCycle = (delta: number) =>
    setS((p) => {
      const cycle = [...(p.config.cycle || [])];
      if (delta > 0 && cycle.length < 28) cycle.push(null);
      if (delta < 0 && cycle.length > 2) cycle.pop();
      return { ...p, config: { ...p.config, cycle } };
    });

  async function save() {
    if (validation.errors.length > 0) {
      toast.error("Corrija os erros da escala antes de salvar.");
      return;
    }
    if (!companyId) {
      toast.error("Empresa não encontrada");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        company_id: companyId,
        name: s.name.trim(),
        description: s.description || null,
        kind: s.kind,
        config: s.kind === "semanal" ? { days: s.config.days || {} } : { cycle: s.config.cycle || [], anchor_date: s.config.anchor_date, sunday_off: !!s.config.sunday_off },
        tolerance_minutes: s.tolerance_minutes,
        flex: s.flex?.enabled ? flex : null,
        active: s.active,
      };
      const { error } = s.id
        ? await supabase.from("standard_schedules").update(payload).eq("id", s.id)
        : await supabase.from("standard_schedules").insert([payload]);
      if (error) throw error;
      toast.success(s.id ? "Escala padrão atualizada!" : "Escala padrão criada!");
      onOpenChange(false);
      onSaved();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message || error);
      toast.error("Erro ao salvar: " + message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{s.id ? "Editar escala padrão" : "Nova escala padrão"}</DialogTitle>
          <DialogDescription>
            Monte qualquer horário: semanal (cada dia com seu horário) ou ciclo de revezamento (12x36, 24x48, 6x1...).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">Começar de um modelo</p>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p, i) => (
                <Button key={p.label} type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => applyPreset(i)}>
                  {p.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium" htmlFor="std-name">Nome da escala</label>
              <Input id="std-name" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} placeholder="Ex.: Administrativo 44h" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Tipo <HelpTip text="Semanal: horário fixo por dia da semana. Ciclo: sequência de dias que se repete (ex.: 12x36, 6x1, 5x2)." /></label>
              <Select value={s.kind} onValueChange={(v) => setKind(v as StdKind)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="semanal">Semanal (por dia da semana)</SelectItem>
                  <SelectItem value="ciclo">Ciclo / revezamento</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {s.kind === "semanal" ? (
            <div className="border rounded-md divide-y">
              {WEEK_DAYS.map((w) => {
                const d = s.config.days?.[w.id];
                return (
                  <div key={w.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <label className="flex items-center gap-2 w-28 text-sm">
                      <Checkbox checked={!!d} onCheckedChange={(c) => setWeekDay(w.id, c ? { ...DEFAULT_DAY } : null)} />
                      <span className={d ? "font-medium" : "text-muted-foreground"}>{w.label}</span>
                    </label>
                    {d ? <DayEditor value={d} onChange={(nd) => setWeekDay(w.id, nd)} /> : <span className="text-xs text-muted-foreground">Folga</span>}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-4">
                <div className="space-y-1">
                  <label className="text-xs font-medium" htmlFor="std-anchor">Data do 1º dia do ciclo <HelpTip text="Data em que o ciclo começa (dia 1). O sistema conta a partir dela para saber quais dias são de trabalho." /></label>
                  <Input id="std-anchor" type="date" className="w-44" value={s.config.anchor_date || ""} onChange={(e) => setS({ ...s, config: { ...s.config, anchor_date: e.target.value } })} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium">Dias no ciclo</span>
                  <Button type="button" size="icon" variant="outline" className="h-8 w-8" onClick={() => resizeCycle(-1)} aria-label="Remover dia do ciclo">
                    <Minus className="h-3 w-3" />
                  </Button>
                  <span className="w-6 text-center tabular-nums">{s.config.cycle?.length || 0}</span>
                  <Button type="button" size="icon" variant="outline" className="h-8 w-8" onClick={() => resizeCycle(1)} aria-label="Adicionar dia ao ciclo">
                    <Plus className="h-3 w-3" />
                  </Button>
                </div>
                <label className="flex items-center gap-2 text-sm pb-1.5">
                  <Checkbox checked={!!s.config.sunday_off} onCheckedChange={(c) => setS({ ...s, config: { ...s.config, sunday_off: c === true } })} />
                  Domingo sempre folga
                </label>
              </div>
              <div className="border rounded-md divide-y">
                {(s.config.cycle || []).map((d, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-3 px-3 py-2">
                    <label className="flex items-center gap-2 w-28 text-sm">
                      <Checkbox checked={!!d} onCheckedChange={(c) => setCycleDay(i, c ? { start: "07:00", end: "19:00", break_minutes: 60 } : null)} />
                      <span className={d ? "font-medium" : "text-muted-foreground"}>Dia {i + 1}</span>
                    </label>
                    {d ? <DayEditor value={d} onChange={(nd) => setCycleDay(i, nd)} /> : <span className="text-xs text-muted-foreground">Folga</span>}
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                O ciclo se repete a partir da data informada. Saída menor que a entrada vira a meia-noite; entrada igual à saída é turno de 24h.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="std-tol">Tolerância por marcação (min) <HelpTip text="Variações de até este valor por marcação (o dobro no dia) não geram falta nem extra. CLT art. 58, §1º: até 5 min." /></label>
              <Input id="std-tol" type="number" min={0} max={10} value={s.tolerance_minutes} onChange={(e) => setS({ ...s, tolerance_minutes: Number(e.target.value) || 0 })} />
            </div>
            <label className="flex items-center gap-2 text-sm sm:pt-6">
              <Switch checked={s.active} onCheckedChange={(c) => setS({ ...s, active: c })} />
              Escala ativa
            </label>
          </div>

          <div className="border rounded-md p-3 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">Compensado: horário e dia de trabalho flexível</p>
                <p className="text-xs text-muted-foreground">Apura pelo saldo do período em vez do dia/horário previsto.</p>
              </div>
              <Switch checked={!!s.flex?.enabled} onCheckedChange={(c) => setFlex({ enabled: c })} aria-label="Habilitar compensação flexível" />
            </div>
            {s.flex?.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Select value={flex.period} onValueChange={(v) => setFlex({ period: v as FlexConfig["period"] })}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="semanal">Apuração semanal</SelectItem>
                    <SelectItem value="mensal">Apuração mensal</SelectItem>
                  </SelectContent>
                </Select>
                <Input placeholder="Referência do acordo" value={flex.agreementReference || ""} onChange={(e) => setFlex({ agreementReference: e.target.value })} />
                {flex.period === "mensal" && (
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-xs font-medium" htmlFor="std-monthly">Carga horária mensal (horas) — opcional</label>
                    <Input
                      id="std-monthly"
                      type="number"
                      min={0}
                      max={220}
                      step={0.5}
                      className="w-40"
                      placeholder="Ex.: 45"
                      value={flex.monthlyTargetMinutes ? flex.monthlyTargetMinutes / 60 : ""}
                      onChange={(e) => {
                        const h = Number(e.target.value);
                        setFlex({ monthlyTargetMinutes: Number.isFinite(h) && h > 0 ? Math.round(h * 60) : undefined });
                      }}
                    />
                    <p className="text-xs text-muted-foreground">
                      Se preenchida, o mês é apurado contra esta carga (ex.: 45h), e não contra a soma dos dias da escala.
                      Os dias marcados acima servem de referência para o horário e para não marcar falta em dia sem trabalho.
                    </p>
                  </div>
                )}
                <label className="flex items-start gap-2 text-sm sm:col-span-2">
                  <Checkbox checked={flex.hasAgreement} onCheckedChange={(c) => setFlex({ hasAgreement: c === true })} />
                  Existe acordo individual ou instrumento coletivo válido autorizando a compensação
                </label>
              </div>
            )}
          </div>

          <div className="rounded-md border p-3 space-y-1.5" aria-live="polite">
            {validation.errors.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-green-700">
                <CheckCircle2 className="h-4 w-4" /> Escala válida
              </p>
            ) : (
              validation.errors.map((e) => (
                <p key={e} className="flex items-start gap-2 text-sm text-destructive">
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /> {e}
                </p>
              ))
            )}
            {validation.warnings.map((w) => (
              <p key={w} className="flex items-start gap-2 text-xs text-amber-700">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {w}
              </p>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button type="button" onClick={save} disabled={saving || validation.errors.length > 0}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Salvar escala
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LinkDialog({
  schedule,
  employees,
  onOpenChange,
  onSaved,
}: {
  schedule: StandardSchedule | null;
  employees: EmployeeRow[];
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (schedule) {
      setSelected(new Set(employees.filter((e) => e.standard_schedule_id === schedule.id).map((e) => e.id)));
      setFilter("");
    }
  }, [schedule, employees]);

  const visible = employees.filter((e) => `${e.code || ""} ${e.name}`.toLowerCase().includes(filter.toLowerCase()));

  async function save() {
    if (!schedule) return;
    setSaving(true);
    try {
      const wasLinked = employees.filter((e) => e.standard_schedule_id === schedule.id).map((e) => e.id);
      const toUnlink = wasLinked.filter((id) => !selected.has(id));
      const toLink = Array.from(selected).filter((id) => !wasLinked.includes(id));
      if (toLink.length > 0) {
        const { error } = await supabase.from("employees").update({ standard_schedule_id: schedule.id }).in("id", toLink);
        if (error) throw error;
      }
      if (toUnlink.length > 0) {
        const { error } = await supabase.from("employees").update({ standard_schedule_id: null }).in("id", toUnlink);
        if (error) throw error;
      }
      toast.success("Vínculos atualizados!");
      onOpenChange(false);
      onSaved();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message || error);
      toast.error("Erro ao vincular: " + message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={!!schedule} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Funcionários na escala "{schedule?.name}"</DialogTitle>
          <DialogDescription>
            Os marcados terão o espelho de ponto calculado somente por esta escala. Um funcionário só pode estar em uma escala padrão.
          </DialogDescription>
        </DialogHeader>
        <Input placeholder="Buscar por nome ou código" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <div className="border rounded-md divide-y max-h-[50vh] overflow-y-auto">
          {visible.map((e) => {
            const elsewhere = e.standard_schedule_id && e.standard_schedule_id !== schedule?.id;
            return (
              <label key={e.id} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted/40">
                <Checkbox
                  checked={selected.has(e.id)}
                  onCheckedChange={(c) =>
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (c) next.add(e.id);
                      else next.delete(e.id);
                      return next;
                    })
                  }
                />
                <span className="w-10 text-muted-foreground tabular-nums">{e.code}</span>
                <span className="flex-1">{e.name}</span>
                {elsewhere && <span className="text-xs text-amber-700">em outra escala</span>}
              </label>
            );
          })}
        </div>
        <DialogFooter>
          <span className="mr-auto text-sm text-muted-foreground self-center">{selected.size} selecionado(s)</span>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Salvar vínculos
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function StandardSchedules() {
  const [schedules, setSchedules] = useState<StandardSchedule[]>([]);
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [missingTable, setMissingTable] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<StandardSchedule | null>(null);
  const [linking, setLinking] = useState<StandardSchedule | null>(null);

  async function load() {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { data: profile } = await supabase.from("profiles").select("company_id").eq("id", user?.id).single();
      const cid = profile?.company_id || null;
      setCompanyId(cid);
      if (!cid) throw new Error("Empresa não encontrada");

      const { data, error } = await supabase.from("standard_schedules").select("*").eq("company_id", cid).order("name");
      if (error) {
        if (error.code === "42P01" || error.code === "PGRST205" || /standard_schedules/.test(error.message)) {
          setMissingTable(true);
          return;
        }
        throw error;
      }
      setMissingTable(false);
      setSchedules((data as StandardSchedule[]) || []);

      const { data: emps, error: empError } = await supabase
        .from("employees")
        .select("id, name, code, standard_schedule_id")
        .eq("company_id", cid)
        .order("name");
      if (empError) throw empError;
      setEmployees((emps as EmployeeRow[]) || []);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String((error as { message?: string })?.message || error);
      toast.error("Erro ao carregar escalas padrão: " + message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function remove(s: StandardSchedule) {
    const count = employees.filter((e) => e.standard_schedule_id === s.id).length;
    const msg = count > 0
      ? `Excluir a escala "${s.name}"? ${count} funcionário(s) vinculado(s) voltarão a usar a escala anterior deles.`
      : `Excluir a escala "${s.name}"?`;
    if (!confirm(msg)) return;
    const { error } = await supabase.from("standard_schedules").delete().eq("id", s.id);
    if (error) {
      toast.error("Erro ao excluir: " + error.message);
      return;
    }
    toast.success("Escala excluída");
    load();
  }

  return (
    <DashboardLayout>
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-2xl font-bold tracking-tight">Escala Padrão</h2>
        <Button onClick={() => { setEditing(null); setEditOpen(true); }} disabled={missingTable || loading}>
          <Plus className="mr-2 h-4 w-4" /> Nova escala padrão
        </Button>
      </div>
      <p className="text-sm text-muted-foreground mb-6 max-w-3xl">
        Funcionários vinculados a uma escala padrão têm o espelho de ponto e os relatórios calculados somente por ela.
        A escala é validada ao gerar a folha: se estiver inválida, a folha não é gerada até ser corrigida.
      </p>

      {missingTable ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          A tabela de escalas padrão ainda não existe no banco. Rode o arquivo <code>create_standard_schedules_table.sql</code> no SQL Editor do Supabase e recarregue a página.
        </div>
      ) : (
        <div className="rounded-md border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Nome</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Horário</TableHead>
                <TableHead>Validação</TableHead>
                <TableHead>Vinculados</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin inline" /></TableCell>
                </TableRow>
              ) : schedules.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">Nenhuma escala padrão cadastrada.</TableCell>
                </TableRow>
              ) : (
                schedules.map((s) => {
                  const v = validateStandardSchedule(s);
                  const linked = employees.filter((e) => e.standard_schedule_id === s.id).length;
                  return (
                    <TableRow key={s.id} className={s.active ? "" : "opacity-60"}>
                      <TableCell className="font-medium">
                        {s.name}
                        {!s.active && <Badge variant="outline" className="ml-2">Inativa</Badge>}
                        {s.flex?.enabled && <Badge variant="secondary" className="ml-2">Flexível</Badge>}
                      </TableCell>
                      <TableCell>{s.kind === "semanal" ? "Semanal" : "Ciclo"}</TableCell>
                      <TableCell className="text-sm max-w-xs">{describeSchedule(s)}</TableCell>
                      <TableCell>
                        {v.errors.length > 0 ? (
                          <span className="text-destructive text-sm" title={v.errors.join("\n")}>{v.errors.length} erro(s)</span>
                        ) : (
                          <span className="text-green-700 text-sm" title={v.warnings.join("\n")}>
                            Válida{v.warnings.length > 0 ? ` · ${v.warnings.length} aviso(s)` : ""}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>{linked}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" title="Vincular funcionários" aria-label="Vincular funcionários" onClick={() => setLinking(s)}>
                            <Users className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Editar" aria-label="Editar" onClick={() => { setEditing(s); setEditOpen(true); }}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" title="Excluir" aria-label="Excluir" className="text-destructive" onClick={() => remove(s)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <ScheduleDialog open={editOpen} onOpenChange={setEditOpen} initial={editing} companyId={companyId} onSaved={load} />
      <LinkDialog schedule={linking} employees={employees} onOpenChange={(v) => !v && setLinking(null)} onSaved={load} />
    </DashboardLayout>
  );
}
