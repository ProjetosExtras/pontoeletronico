import { useEffect, useState } from "react";
import { endOfMonth, format, parseISO, startOfMonth } from "date-fns";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { CalendarCheck, Loader2, Trash2 } from "lucide-react";
import { HelpTip } from "@/components/dashboard/HelpTip";
import { DAY_CLASSIFICATIONS_TABLE, type DayClassification } from "@/utils/timesheetRules";

type Emp = { id: string; name: string };
type Row = { id: string; employee_id: string; day: string; kind: DayClassification; note: string | null };

const isMissingTable = (error: { code?: string; message?: string } | null, status?: number) =>
  status === 404 || (!!error && (error.code === "42P01" || error.code === "PGRST205" || /day_classifications/.test(error.message || "")));

/**
 * Classificação manual, como folga ou falta, dos dias previstos na escala e não
 * trabalhados (regra "Flexibilização dos dias de trabalho").
 */
export function DayClassificationDialog({
  preSelectedEmployeeId,
  preSelectedMonth,
  onChanged,
  triggerLabel = "Classificar dias",
}: {
  preSelectedEmployeeId?: string;
  preSelectedMonth?: string;
  onChanged?: () => void;
  triggerLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Emp[]>([]);
  const [employeeId, setEmployeeId] = useState<string>("");
  const [month, setMonth] = useState<string>(format(new Date(), "yyyy-MM"));
  const [day, setDay] = useState<string>("");
  const [kind, setKind] = useState<DayClassification>("folga");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [missingTable, setMissingTable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (preSelectedEmployeeId && preSelectedEmployeeId !== "all") setEmployeeId(preSelectedEmployeeId);
    if (preSelectedMonth) setMonth(preSelectedMonth);
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const { data: profile } = await supabase.from("profiles").select("company_id").eq("id", user?.id).single();
      const cid = profile?.company_id || null;
      setCompanyId(cid);
      if (!cid) return;
      const { data } = await supabase.from("employees").select("id, name").eq("company_id", cid).order("name");
      setEmployees((data || []) as Emp[]);
    })();
  }, [open, preSelectedEmployeeId, preSelectedMonth]);

  async function loadRows() {
    if (!companyId) return;
    if (!employeeId || !month) {
      const { error, status } = await supabase.from(DAY_CLASSIFICATIONS_TABLE).select("id").eq("company_id", companyId).limit(1);
      setMissingTable(isMissingTable(error, status));
      setRows([]);
      return;
    }
    setLoading(true);
    const start = format(startOfMonth(parseISO(`${month}-01`)), "yyyy-MM-dd");
    const end = format(endOfMonth(parseISO(`${month}-01`)), "yyyy-MM-dd");
    const { data, error, status } = await supabase
      .from(DAY_CLASSIFICATIONS_TABLE)
      .select("id, employee_id, day, kind, note")
      .eq("company_id", companyId)
      .eq("employee_id", employeeId)
      .gte("day", start)
      .lte("day", end)
      .order("day");
    setMissingTable(isMissingTable(error, status));
    setRows(error ? [] : ((data || []) as Row[]));
    setLoading(false);
  }

  useEffect(() => { if (open) loadRows(); }, [open, companyId, employeeId, month]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!companyId || !employeeId || !day) {
      toast.error("Escolha o funcionário e o dia.");
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase
        .from(DAY_CLASSIFICATIONS_TABLE)
        .upsert({ company_id: companyId, employee_id: employeeId, day, kind, note: note.trim() || null }, { onConflict: "employee_id,day" });
      if (error) throw error;
      toast.success(`Dia ${format(parseISO(day), "dd/MM/yyyy")} classificado como ${kind === "folga" ? "folga" : "falta"}.`);
      setNote("");
      if (day.slice(0, 7) !== month) setMonth(day.slice(0, 7));
      else await loadRows();
      onChanged?.();
    } catch (error: unknown) {
      toast.error("Erro ao salvar: " + String((error as { message?: string })?.message || error));
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    const { error } = await supabase.from(DAY_CLASSIFICATIONS_TABLE).delete().eq("id", id);
    if (error) {
      toast.error("Erro ao remover: " + error.message);
      return;
    }
    toast.success("Classificação removida. O dia volta a ficar a classificar.");
    await loadRows();
    onChanged?.();
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <CalendarCheck className="mr-2 h-4 w-4" />
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Classificar dias previstos não trabalhados</DialogTitle>
          <DialogDescription>
            Com a regra "Flexibilização dos dias de trabalho" ligada, o dia previsto na escala e não trabalhado não vira falta sozinho:
            aparece como "A CLASSIFICAR" no espelho até ser classificado aqui como folga ou falta.
          </DialogDescription>
        </DialogHeader>

        {missingTable && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
            A tabela de classificações ainda não existe. Rode <code>create_day_classifications_table.sql</code> no SQL Editor do Supabase.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium">Funcionário</label>
            <Select value={employeeId} onValueChange={setEmployeeId}>
              <SelectTrigger><SelectValue placeholder="Escolha o funcionário" /></SelectTrigger>
              <SelectContent>
                {employees.map((e) => <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium" htmlFor="cls-day">Dia</label>
            <Input id="cls-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium flex items-center gap-1">
              Classificação <HelpTip text="Folga: o dia não gera falta. Falta: a carga prevista do dia conta como falta." />
            </label>
            <Select value={kind} onValueChange={(v) => setKind(v as DayClassification)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="folga">Folga</SelectItem>
                <SelectItem value="falta">Falta</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label className="text-xs font-medium" htmlFor="cls-note">Observação (opcional)</label>
            <Input id="cls-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: trocou pelo sábado 14/12" />
          </div>
        </div>
        <Button onClick={save} disabled={saving || missingTable || !employeeId || !day}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Salvar classificação
        </Button>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Classificados no mês</p>
            <Input type="month" className="h-8 w-40" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mês" />
          </div>
          <div className="rounded-md border divide-y max-h-56 overflow-y-auto">
            {loading ? (
              <p className="p-3 text-sm text-muted-foreground">Carregando...</p>
            ) : !employeeId ? (
              <p className="p-3 text-sm text-muted-foreground">Escolha um funcionário.</p>
            ) : rows.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">Nenhum dia classificado neste mês.</p>
            ) : (
              rows.map((r) => (
                <div key={r.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="tabular-nums">{format(parseISO(r.day), "dd/MM/yyyy")}</span>
                  <Badge variant={r.kind === "falta" ? "destructive" : "secondary"}>{r.kind === "falta" ? "Falta" : "Folga"}</Badge>
                  <span className="flex-1 truncate text-muted-foreground">{r.note}</span>
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => remove(r.id)} aria-label="Remover classificação">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
