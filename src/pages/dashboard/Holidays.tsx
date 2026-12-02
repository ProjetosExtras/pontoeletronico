import { HelpTip } from "@/components/dashboard/HelpTip";
import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { supabase } from "@/lib/supabase";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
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
import { ChevronLeft, ChevronRight, Download, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { SCOPE_LABELS, nationalHolidays, type Holiday, type HolidayScope } from "@/utils/holidays";

const errMsg = (error: unknown) =>
  error instanceof Error ? error.message : String((error as { message?: string })?.message || error);

const emptyHoliday = (year: number): Holiday => ({
  id: "",
  holiday_date: `${year}-01-01`,
  name: "",
  scope: "municipal",
  recurring: false,
  day_off: true,
});

const parseIso = (iso: string) => new Date(`${iso}T00:00:00`);

function HolidayDialog({
  open,
  onOpenChange,
  initial,
  year,
  companyId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initial: Holiday | null;
  year: number;
  companyId: string | null;
  onSaved: () => void;
}) {
  const [h, setH] = useState<Holiday>(emptyHoliday(year));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setH(initial ? { ...initial } : emptyHoliday(year));
  }, [open, initial, year]);

  const valid = h.name.trim().length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(h.holiday_date);

  async function save() {
    if (!valid || !companyId) return;
    setSaving(true);
    try {
      const payload = {
        company_id: companyId,
        holiday_date: h.holiday_date,
        name: h.name.trim(),
        scope: h.scope,
        recurring: h.recurring,
        day_off: h.day_off,
      };
      const { error } = h.id
        ? await supabase.from("holidays").update(payload).eq("id", h.id)
        : await supabase.from("holidays").insert([payload]);
      if (error) throw error;
      toast.success(h.id ? "Feriado atualizado!" : "Feriado cadastrado!");
      onOpenChange(false);
      onSaved();
    } catch (error: unknown) {
      const msg = errMsg(error);
      toast.error(msg.includes("holidays_company_date_name_key") ? "Já existe um feriado com esse nome nessa data." : "Erro ao salvar: " + msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{h.id ? "Editar feriado" : "Novo feriado"}</DialogTitle>
          <DialogDescription>O feriado aparece na folha de ponto do dia.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium" htmlFor="hol-name">Nome</label>
            <Input id="hol-name" value={h.name} onChange={(e) => setH({ ...h, name: e.target.value })} placeholder="Ex.: Aniversário da cidade" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium" htmlFor="hol-date">Data</label>
              <Input id="hol-date" type="date" value={h.holiday_date} onChange={(e) => setH({ ...h, holiday_date: e.target.value })} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Tipo <HelpTip text="Só para organização. Ponto facultativo já vem sem dispensar o expediente." /></label>
              <Select
                value={h.scope}
                onValueChange={(v) => setH({ ...h, scope: v as HolidayScope, day_off: v === "facultativo" ? false : h.day_off })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(SCOPE_LABELS) as HolidayScope[]).map((s) => (
                    <SelectItem key={s} value={s}>{SCOPE_LABELS[s]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={h.recurring} onCheckedChange={(c) => setH({ ...h, recurring: c === true })} />
            <span>Repete todo ano no mesmo dia<br /><span className="text-xs text-muted-foreground">Para datas fixas (ex.: aniversário da cidade). Não use para Carnaval, Sexta-feira Santa ou Corpus Christi, que mudam de data.</span></span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={h.day_off} onCheckedChange={(c) => setH({ ...h, day_off: c === true })} />
            <span>Dispensa o expediente<br /><span className="text-xs text-muted-foreground">Desmarcado: aparece na folha, mas quem não trabalhar fica com falta (ponto facultativo em que a empresa funciona).</span></span>
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={save} disabled={!valid || saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function Holidays() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [rows, setRows] = useState<Holiday[]>([]);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [missingTable, setMissingTable] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editing, setEditing] = useState<Holiday | null>(null);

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
      const { data, error } = await supabase
        .from("holidays")
        .select("*")
        .eq("company_id", cid)
        .or(`recurring.eq.true,and(holiday_date.gte.${year}-01-01,holiday_date.lte.${year}-12-31)`);
      if (error) {
        if (error.code === "42P01" || error.code === "PGRST205" || /holidays/.test(error.message)) {
          setMissingTable(true);
          return;
        }
        throw error;
      }
      setMissingTable(false);
      setRows((data as Holiday[]) || []);
    } catch (error: unknown) {
      toast.error("Erro ao carregar feriados: " + errMsg(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year]);

  // Recorrentes aparecem na data deste ano
  const list = useMemo(
    () =>
      rows
        .map((h) => ({ ...h, shownDate: h.recurring ? `${year}-${h.holiday_date.slice(5)}` : h.holiday_date }))
        .sort((a, b) => a.shownDate.localeCompare(b.shownDate)),
    [rows, year],
  );

  async function importNational() {
    if (!companyId) return;
    const national = nationalHolidays(year);
    const existing = new Set(list.map((h) => `${h.shownDate}|${h.name.toLowerCase()}`));
    const existingDates = new Set(list.map((h) => h.shownDate));
    const missing = national.filter((n) => !existing.has(`${n.holiday_date}|${n.name.toLowerCase()}`) && !existingDates.has(n.holiday_date));
    if (missing.length === 0) {
      toast.info(`Os feriados nacionais de ${year} já estão cadastrados.`);
      return;
    }
    if (!confirm(`Cadastrar ${missing.length} feriado(s) nacional(is) de ${year}?\n\n${missing.map((m) => `${m.holiday_date.split("-").reverse().join("/")} - ${m.name}`).join("\n")}`)) return;
    setImporting(true);
    try {
      const { error } = await supabase.from("holidays").insert(missing.map((m) => ({ ...m, company_id: companyId })));
      if (error) throw error;
      toast.success(`${missing.length} feriado(s) cadastrado(s).`);
      load();
    } catch (error: unknown) {
      toast.error("Erro ao importar: " + errMsg(error));
    } finally {
      setImporting(false);
    }
  }

  async function remove(h: Holiday) {
    const msg = h.recurring ? `Excluir "${h.name}"? Ele repete todo ano e sairá de todos os anos.` : `Excluir "${h.name}"?`;
    if (!confirm(msg)) return;
    const { error } = await supabase.from("holidays").delete().eq("id", h.id);
    if (error) {
      toast.error("Erro ao excluir: " + error.message);
      return;
    }
    toast.success("Feriado excluído");
    load();
  }

  return (
    <DashboardLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
        <h2 className="text-2xl font-bold tracking-tight">Feriados</h2>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => setYear((y) => y - 1)} aria-label="Ano anterior">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="w-14 text-center font-semibold tabular-nums">{year}</span>
          <Button variant="outline" size="icon" onClick={() => setYear((y) => y + 1)} aria-label="Próximo ano">
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant="outline" onClick={importNational} disabled={missingTable || loading || importing}>
            {importing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            Importar nacionais de {year}
          </Button>
          <Button onClick={() => { setEditing(null); setEditOpen(true); }} disabled={missingTable || loading}>
            <Plus className="mr-2 h-4 w-4" /> Novo feriado
          </Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground mb-6 max-w-3xl">
        Os feriados aparecem na folha de ponto. Nos que dispensam o expediente, quem estava escalado e não trabalhou não fica com falta.
      </p>

      {missingTable ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm">
          A tabela de feriados ainda não existe no banco. Rode o arquivo <code>create_holidays_table.sql</code> no SQL Editor do Supabase e recarregue a página.
        </div>
      ) : (
        <div className="rounded-md border bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Data</TableHead>
                <TableHead>Dia</TableHead>
                <TableHead>Feriado</TableHead>
                <TableHead>Tipo</TableHead>
                <TableHead>Expediente</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8"><Loader2 className="h-6 w-6 animate-spin inline" /></TableCell>
                </TableRow>
              ) : list.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                    Nenhum feriado em {year}. Use "Importar nacionais de {year}" para começar.
                  </TableCell>
                </TableRow>
              ) : (
                list.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell className="tabular-nums">{format(parseIso(h.shownDate), "dd/MM/yyyy")}</TableCell>
                    <TableCell className="capitalize">{format(parseIso(h.shownDate), "EEEE", { locale: ptBR })}</TableCell>
                    <TableCell className="font-medium">
                      {h.name}
                      {h.recurring && <Badge variant="secondary" className="ml-2">Todo ano</Badge>}
                    </TableCell>
                    <TableCell>{SCOPE_LABELS[h.scope] || h.scope}</TableCell>
                    <TableCell>{h.day_off ? "Dispensado" : <span className="text-amber-700">Normal</span>}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" aria-label="Editar" title="Editar" onClick={() => { setEditing(h); setEditOpen(true); }}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" aria-label="Excluir" title="Excluir" className="text-destructive" onClick={() => remove(h)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <HolidayDialog open={editOpen} onOpenChange={setEditOpen} initial={editing} year={year} companyId={companyId} onSaved={load} />
    </DashboardLayout>
  );
}
