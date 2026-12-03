import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { supabase } from "@/lib/supabase";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { HelpTip, Tip } from "@/components/dashboard/HelpTip";
import FaceCapture from "@/components/FaceCapture";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { CheckCircle2, Loader2, ScanFace, Search, Trash2, XCircle } from "lucide-react";
import { FACE_MATCH_THRESHOLD, faceDistance } from "@/utils/faceBiometrics";

type Emp = { id: string; name: string; code: string | null; cpf: string | null };
type Sample = { id: string; employee_id: string; descriptor: number[]; created_at: string };

const TABLE = "employee_face_samples";
// Duas capturas de frente: na tela de ponto pelo menos 2 fotos precisam conferir
const ENROLL_SAMPLES = 4;
const ENROLL_HINTS = [
  "Olhe de frente para a câmera.",
  "Continue de frente, sem sorrir.",
  "Vire levemente o rosto para a esquerda.",
  "Vire levemente o rosto para a direita.",
];
/** Amostras do mesmo cadastro mais distantes que isto indicam captura ruim. */
const MAX_INTERNAL_DISTANCE = 0.5;
/** Rosto parecido demais com o de outro funcionário. */
const DUPLICATE_DISTANCE = 0.5;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String((e as { message?: string })?.message || e));
const isMissingTable = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || /employee_face_samples/.test(e.message || ""));

function EnrollDialog({
  emp, companyId, samples, employees, onOpenChange, onSaved,
}: {
  emp: Emp | null;
  companyId: string | null;
  samples: Sample[];
  employees: Emp[];
  onOpenChange: (o: boolean) => void;
  onSaved: () => void;
}) {
  const [consent, setConsent] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setConsent(false);
    setCapturing(false);
    setProblem(null);
    setAttempt(0);
  }, [emp]);

  const hasSamples = !!emp && samples.some((s) => s.employee_id === emp.id);

  const handleDone = async (descriptors: number[][]) => {
    if (!emp || !companyId) return;
    setCapturing(false);
    // As capturas precisam ser da mesma pessoa
    let worst = 0;
    for (let i = 0; i < descriptors.length; i++)
      for (let j = i + 1; j < descriptors.length; j++) worst = Math.max(worst, faceDistance(descriptors[i], descriptors[j]));
    if (worst > MAX_INTERNAL_DISTANCE) {
      setProblem("As capturas ficaram muito diferentes entre si (luz ruim ou outra pessoa na frente). Tente de novo.");
      return;
    }
    // Não pode ser o rosto de outro funcionário já cadastrado
    const others = samples.filter((s) => s.employee_id !== emp.id);
    let dup: { emp?: Emp; d: number } | null = null;
    for (const s of others) {
      const d = Math.min(...descriptors.map((x) => faceDistance(x, s.descriptor)));
      if (d < DUPLICATE_DISTANCE && (!dup || d < dup.d)) dup = { emp: employees.find((e) => e.id === s.employee_id), d };
    }
    if (dup) {
      setProblem(`Este rosto é muito parecido com o de ${dup.emp ? `${dup.emp.code ? `${dup.emp.code} - ` : ""}${dup.emp.name}` : "outro funcionário"}, já cadastrado. Confira se é a pessoa certa.`);
      return;
    }

    setSaving(true);
    try {
      // Grava as novas antes de apagar as antigas, para não ficar sem cadastro se algo falhar
      const oldIds = samples.filter((s) => s.employee_id === emp.id).map((s) => s.id);
      const ins = await supabase.from(TABLE).insert(
        descriptors.map((d) => ({ company_id: companyId, employee_id: emp.id, descriptor: d, consent_confirmed: true })),
      );
      if (ins.error) throw ins.error;
      if (oldIds.length > 0) {
        const del = await supabase.from(TABLE).delete().in("id", oldIds);
        if (del.error) throw del.error;
      }
      toast.success(`Biometria facial de ${emp.name} cadastrada.`);
      onSaved();
      onOpenChange(false);
    } catch (e) {
      toast.error("Erro ao salvar a biometria: " + errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={!!emp} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{hasSamples ? "Recadastrar" : "Cadastrar"} biometria facial</DialogTitle>
          <DialogDescription>
            {emp ? `${emp.code ? `Matrícula ${emp.code} - ` : ""}${emp.name}` : ""}
          </DialogDescription>
        </DialogHeader>

        {!capturing ? (
          <div className="space-y-4">
            {problem && (
              <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">{problem}</div>
            )}
            <ul className="list-disc pl-5 text-sm text-muted-foreground space-y-1">
              <li>O funcionário deve ficar sozinho na frente da câmera, sem boné, óculos escuros ou máscara.</li>
              <li>Serão feitas {ENROLL_SAMPLES} capturas: de frente e virando levemente o rosto.</li>
              <li>Só os dados numéricos do rosto são guardados, não a foto.</li>
              {hasSamples && <li>O cadastro atual será substituído.</li>}
            </ul>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={consent} onCheckedChange={(c) => setConsent(c === true)} />
              <span>
                O funcionário autorizou o uso da sua biometria facial para o registro de ponto.
                <span className="block text-xs text-muted-foreground">Biometria é dado pessoal sensível (LGPD art. 11): guarde o termo de consentimento assinado.</span>
              </span>
            </label>
          </div>
        ) : (
          <FaceCapture
            key={attempt}
            samples={ENROLL_SAMPLES}
            hints={ENROLL_HINTS}
            onDone={handleDone}
            onError={(m) => { setCapturing(false); setProblem(m); }}
          />
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancelar</Button>
          {!capturing && (
            <Button onClick={() => { setProblem(null); setAttempt((a) => a + 1); setCapturing(true); }} disabled={!consent || saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ScanFace className="mr-2 h-4 w-4" />}
              {problem ? "Tentar de novo" : "Abrir câmera"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TestDialog({ emp, samples, onOpenChange }: { emp: Emp | null; samples: Sample[]; onOpenChange: (o: boolean) => void }) {
  const [result, setResult] = useState<{ ok: boolean; d: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setResult(null); }, [emp]);
  const own = emp ? samples.filter((s) => s.employee_id === emp.id) : [];

  return (
    <Dialog open={!!emp} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Testar reconhecimento</DialogTitle>
          <DialogDescription>{emp ? `${emp.code ? `Matrícula ${emp.code} - ` : ""}${emp.name}` : ""}</DialogDescription>
        </DialogHeader>
        {result ? (
          <div className="text-center py-6 space-y-2">
            {result.ok ? <CheckCircle2 className="h-12 w-12 text-green-600 mx-auto" /> : <XCircle className="h-12 w-12 text-red-600 mx-auto" />}
            <p className="font-semibold">{result.ok ? "Rosto reconhecido" : "Rosto não reconhecido"}</p>
            <p className="text-xs text-muted-foreground">
              Diferença {result.d.toFixed(2)} (aceita até {FACE_MATCH_THRESHOLD.toFixed(2)}). {result.ok ? "" : "Se for a pessoa certa, recadastre com melhor iluminação."}
            </p>
          </div>
        ) : (
          <FaceCapture
            key={attempt}
            onDone={(ds) => {
              const d = Math.min(...own.map((s) => faceDistance(s.descriptor, ds[0])));
              setResult({ ok: d <= FACE_MATCH_THRESHOLD, d });
            }}
            onError={(m) => toast.error(m)}
          />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Fechar</Button>
          {result && <Button onClick={() => { setResult(null); setAttempt((a) => a + 1); }}>Testar de novo</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function FaceBiometrics() {
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Emp[]>([]);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [loading, setLoading] = useState(true);
  const [missingTable, setMissingTable] = useState(false);
  const [search, setSearch] = useState("");
  const [enrollEmp, setEnrollEmp] = useState<Emp | null>(null);
  const [testEmp, setTestEmp] = useState<Emp | null>(null);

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
      const [empRes, smpRes] = await Promise.all([
        supabase.from("employees").select("id, name, code, cpf").eq("company_id", cid).order("name"),
        supabase.from(TABLE).select("id, employee_id, descriptor, created_at").eq("company_id", cid),
      ]);
      if (empRes.error) throw empRes.error;
      setEmployees((empRes.data || []) as Emp[]);
      if (smpRes.error) {
        if (isMissingTable(smpRes.error)) { setMissingTable(true); setSamples([]); }
        else throw smpRes.error;
      } else {
        setMissingTable(false);
        setSamples((smpRes.data || []) as Sample[]);
      }
    } catch (e) {
      toast.error("Erro ao carregar: " + errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function remove(emp: Emp) {
    if (!confirm(`Excluir a biometria facial de ${emp.name}? Depois disso ele(a) bate o ponto só com matrícula e CPF até ser cadastrado(a) de novo.`)) return;
    const { error } = await supabase.from(TABLE).delete().eq("employee_id", emp.id);
    if (error) toast.error("Erro ao excluir: " + error.message);
    else { toast.success("Biometria excluída."); load(); }
  }

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees
      .filter((e) => !q || e.name.toLowerCase().includes(q) || String(e.code || "").toLowerCase().includes(q))
      .map((e) => {
        const own = samples.filter((s) => s.employee_id === e.id);
        const last = own.reduce<string | null>((acc, s) => (!acc || s.created_at > acc ? s.created_at : acc), null);
        return { emp: e, count: own.length, last };
      })
      .sort((a, b) => {
        // Ativos primeiro (matrícula marcada "inativo" vai para o fim), depois pela matrícula
        const ia = /inativ/i.test(a.emp.code || "") ? 1 : 0;
        const ib = /inativ/i.test(b.emp.code || "") ? 1 : 0;
        const na = parseInt(a.emp.code || "", 10);
        const nb = parseInt(b.emp.code || "", 10);
        return ia - ib || (Number.isNaN(na) ? 1e9 : na) - (Number.isNaN(nb) ? 1e9 : nb) || a.emp.name.localeCompare(b.emp.name);
      });
  }, [employees, samples, search]);

  const enrolled = rows.filter((r) => r.count > 0).length;

  return (
    <DashboardLayout>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2">
          <ScanFace className="h-6 w-6 text-primary" />
          <h2 className="text-2xl font-bold tracking-tight">Biometria Facial</h2>
          <HelpTip side="right" text="Cadastre o rosto de cada funcionário. Na tela de ponto, depois da matrícula e do CPF, a câmera confere o rosto antes de registrar a batida. Quem não tem cadastro continua batendo só com matrícula e CPF." />
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Buscar por nome ou matrícula" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8" />
        </div>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        {loading ? "Carregando..." : `${enrolled} de ${employees.length} funcionários com biometria cadastrada.`}
      </p>

      {missingTable ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          A tabela de biometria ainda não existe no banco. Rode o arquivo <code>create_face_biometrics.sql</code> no SQL Editor do Supabase e recarregue a página.
        </div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-24">Matrícula</TableHead>
                <TableHead>Funcionário</TableHead>
                <TableHead className="w-48">Biometria</TableHead>
                <TableHead className="w-56 text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow><TableCell colSpan={4} className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></TableCell></TableRow>
              ) : rows.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="text-center py-8 text-muted-foreground">Nenhum funcionário encontrado.</TableCell></TableRow>
              ) : rows.map(({ emp, count, last }) => (
                <TableRow key={emp.id}>
                  <TableCell className="font-mono">{emp.code || "-"}</TableCell>
                  <TableCell>
                    {emp.name}
                    {!emp.cpf && (
                      <Tip text="Sem CPF cadastrado: não consegue bater o ponto na tela de ponto, que pede os 3 primeiros dígitos do CPF.">
                        <Badge variant="outline" className="ml-2 text-[10px] border-amber-300 text-amber-700">sem CPF</Badge>
                      </Tip>
                    )}
                  </TableCell>
                  <TableCell>
                    {count > 0 ? (
                      <Tip text={`${count} amostras${last ? `, cadastrada em ${format(new Date(last), "dd/MM/yyyy HH:mm")}` : ""}`}>
                        <Badge variant="outline" className="gap-1 border-green-300 text-green-700"><CheckCircle2 className="h-3 w-3" /> Cadastrada</Badge>
                      </Tip>
                    ) : (
                      <Badge variant="outline" className="text-muted-foreground">Não cadastrada</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right space-x-1">
                    {count > 0 && (
                      <Tip text="Abre a câmera e confere se o rosto bate com o cadastro (não registra ponto).">
                        <Button size="sm" variant="ghost" onClick={() => setTestEmp(emp)}>Testar</Button>
                      </Tip>
                    )}
                    <Tip text={count > 0 ? "Substitui o rosto cadastrado por novas capturas." : "Abre a câmera para cadastrar o rosto do funcionário."}>
                      <Button size="sm" variant={count > 0 ? "outline" : "default"} onClick={() => setEnrollEmp(emp)}>
                        <ScanFace className="mr-1 h-4 w-4" />{count > 0 ? "Recadastrar" : "Cadastrar"}
                      </Button>
                    </Tip>
                    {count > 0 && (
                      <Tip text="Apaga a biometria deste funcionário.">
                        <Button size="icon" variant="ghost" className="h-8 w-8 text-red-600" onClick={() => remove(emp)} aria-label="Excluir biometria">
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </Tip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <EnrollDialog
        emp={enrollEmp}
        companyId={companyId}
        samples={samples}
        employees={employees}
        onOpenChange={(o) => !o && setEnrollEmp(null)}
        onSaved={load}
      />
      <TestDialog emp={testEmp} samples={samples} onOpenChange={(o) => !o && setTestEmp(null)} />
    </DashboardLayout>
  );
}
