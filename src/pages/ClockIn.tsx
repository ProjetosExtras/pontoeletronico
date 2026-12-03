import { useState, useEffect, useRef, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Logo from "@/components/Logo";
import { Clock, LogIn, LogOut, Coffee, ArrowLeft, CheckCircle, User, Building2, KeyRound, Loader2, ScanFace } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { kioskRpc } from "@/lib/supabaseKiosk";
import FaceCapture from "@/components/FaceCapture";
import { announceFaceNotFound, playErrorSound, playSuccessSound, speak, unlockKioskAudio } from "@/utils/kioskSounds";
import { averageDescriptor, readingsAgree } from "@/utils/faceBiometrics";

type PunchType = "entrada" | "intervalo" | "retorno" | "saida";
/**
 * Fluxo: empresa (CNPJ, a cada 30 dias) -> descanso -> (toque) rosto -> botões de ponto.
 * A câmera só liga depois do toque na tela de descanso, para ninguém bater o
 * ponto sem querer só de passar na frente.
 * Alternativa se o rosto não funcionar: matrícula -> 3 dígitos do CPF -> botões.
 */
type Step = "empresa" | "descanso" | "face" | "matricula" | "cpf" | "ponto" | "sucesso";

interface Company {
  id: string;
  name: string;
  /** Dia (yyyy-MM-dd, horário local) em que o CNPJ foi informado. Vale por COMPANY_DAYS dias. */
  date: string;
}

interface Punch {
  type: PunchType;
  timestamp: string;
}

/** Como o funcionário foi identificado (é reenviado ao gravar a batida). */
type Auth = { kind: "face"; descriptor: number[] } | { kind: "cpf"; code: string; cpf3: string };

const COMPANY_KEY = "ponto.empresa";
const RESET_AFTER_MS = 4000;
/**
 * Tocou para bater o ponto e não marcou: volta ao descanso depois de 1 minuto
 * parado (câmera ligada, botões de ponto ou matrícula/CPF sem digitação).
 */
const IDLE_MS = 60000;
/** O CNPJ é pedido de novo a cada 30 dias neste aparelho. */
const COMPANY_DAYS = 30;
/** Tentativas de rosto antes de pedir matrícula e CPF. */
const MAX_FACE_TRIES = 3;

const TYPE_LABELS: Record<PunchType, string> = {
  entrada: "Entrada",
  intervalo: "Saída para Intervalo",
  retorno: "Retorno do Intervalo",
  saida: "Saída",
};

const SHORT_LABELS: Record<PunchType, string> = {
  entrada: "Entrada",
  intervalo: "Intervalo",
  retorno: "Retorno",
  saida: "Saída",
};

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Dias desde que o CNPJ foi informado. */
const daysSince = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  const saved = new Date(y, (m || 1) - 1, d || 1).getTime();
  const [ty, tm, td] = todayKey().split("-").map(Number);
  return Math.round((new Date(ty, tm - 1, td).getTime() - saved) / 86400000);
};

const companyValid = (c: Company | null) => !!c?.id && !!c.date && daysSince(c.date) >= 0 && daysSince(c.date) < COMPANY_DAYS;

/** Empresa informada neste aparelho nos últimos 30 dias. */
const loadCompany = (): Company | null => {
  try {
    const raw = localStorage.getItem(COMPANY_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Company;
    return companyValid(c) ? c : null;
  } catch {
    return null;
  }
};

const maskCnpj = (v: string) => {
  const d = v.replace(/\D/g, "").slice(0, 14);
  return d
    .replace(/^(\d{2})(\d)/, "$1.$2")
    .replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/\.(\d{3})(\d)/, ".$1/$2")
    .replace(/(\d{4})(\d)/, "$1-$2");
};

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** Próxima marcação esperada pela sequência do dia. */
const suggestedType = (punches: Punch[]): PunchType => {
  const order: PunchType[] = ["entrada", "intervalo", "retorno", "saida"];
  return order[punches.length % 4];
};

const rpcError = (error: { code?: string; message?: string; details?: string } | null) => {
  if (!error) return "";
  if (error.code === "PGRST202" || /Could not find the function/i.test(error.message || "")) {
    if (/_face/.test(`${error.message} ${error.details || ""}`)) {
      return "A biometria facial ainda não foi instalada no banco (update_kiosk_face_first.sql).";
    }
    return "A tela de ponto ainda não foi instalada no banco (create_clockin_kiosk_functions.sql).";
  }
  return error.message || "Erro inesperado.";
};

const DEVICE = () => `Tela de Ponto Web - ${navigator.userAgent}`.slice(0, 170);

const ClockIn = () => {
  const [currentTime, setCurrentTime] = useState(new Date());
  const [company, setCompany] = useState<Company | null>(() => loadCompany());
  const [step, setStep] = useState<Step>(() => (loadCompany() ? "descanso" : "empresa"));
  const [cnpj, setCnpj] = useState("");
  const [code, setCode] = useState("");
  const [cpf3, setCpf3] = useState("");
  const [employeeName, setEmployeeName] = useState("");
  const [todayPunches, setTodayPunches] = useState<Punch[]>([]);
  const [lastPunch, setLastPunch] = useState<Punch | null>(null);
  const [busy, setBusy] = useState(false);
  const [auth, setAuth] = useState<Auth | null>(null);
  // Rosto
  const [faceTry, setFaceTry] = useState(1);
  const [faceFailed, setFaceFailed] = useState<string | null>(null);
  const [faceFails, setFaceFails] = useState(0);
  /** Câmera indisponível ou nenhuma biometria cadastrada: começa pela matrícula. */
  const [faceUnavailable, setFaceUnavailable] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>();
  const idleTimer = useRef<ReturnType<typeof setTimeout>>();


  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => {
      clearInterval(timer);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, []);

  /** Volta para a tela de descanso (câmera desligada), mantendo a empresa. */
  const resetEmployee = useCallback(() => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    if (idleTimer.current) clearTimeout(idleTimer.current);
    setCode("");
    setCpf3("");
    setEmployeeName("");
    setTodayPunches([]);
    setLastPunch(null);
    setAuth(null);
    setFaceFailed(null);
    setFaceFails(0);
    setFaceTry((t) => t + 1);
    setStep(company ? "descanso" : "empresa");
  }, [company]);

  /** Toque na tela de descanso: liga a câmera (ou vai para a matrícula se não houver câmera). */
  const wakeUp = () => {
    unlockKioskAudio();
    setFaceFailed(null);
    setFaceFails(0);
    setFaceTry((t) => t + 1);
    setStep(faceUnavailable ? "matricula" : "face");
  };

  // Passaram 30 dias: pede o CNPJ de novo (só fora do meio de uma marcação)
  const expired = !!company && !companyValid(company);
  useEffect(() => {
    if (expired && (step === "descanso" || step === "face" || step === "matricula" || step === "empresa")) {
      localStorage.removeItem(COMPANY_KEY);
      setCompany(null);
      setCnpj("");
      setStep("empresa");
    }
  }, [expired, step]);

  // Câmera, digitação ou botões esquecidos abertos: volta ao descanso
  useEffect(() => {
    const active = step === "face" || step === "matricula" || step === "cpf" || step === "ponto";
    if (!active || busy) return;
    idleTimer.current = setTimeout(resetEmployee, IDLE_MS);
    return () => { if (idleTimer.current) clearTimeout(idleTimer.current); };
  }, [step, resetEmployee, busy, faceTry, code, cpf3]);

  const formatTime = (date: Date) =>
    date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  const formatDate = (date: Date) =>
    date.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });

  const changeCompany = () => {
    localStorage.removeItem(COMPANY_KEY);
    setCompany(null);
    setCnpj("");
    setFaceUnavailable(null);
    resetEmployee();
    setStep("empresa");
  };

  const goToCpfFallback = (reason?: string) => {
    setFaceFailed(null);
    setCode("");
    setCpf3("");
    if (reason) toast.info(reason, { description: "Use a matrícula e os 3 primeiros dígitos do CPF." });
    setStep("matricula");
  };

  // ---------------- Empresa ----------------
  const handleCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    const digits = cnpj.replace(/\D/g, "");
    if (digits.length !== 14) {
      toast.error("CNPJ deve ter 14 dígitos.");
      return;
    }
    setBusy(true);
    try {
      const { data, error } = await kioskRpc("kiosk_find_company", { p_cnpj: digits });
      if (error) throw new Error(rpcError(error));
      const row = (data as { company_id: string; company_name: string }[] | null)?.[0];
      if (!row) {
        toast.error("Empresa não encontrada para este CNPJ.");
        return;
      }
      const c: Company = { id: row.company_id, name: row.company_name, date: todayKey() };
      localStorage.setItem(COMPANY_KEY, JSON.stringify(c));
      setCompany(c);
      setFaceUnavailable(null);
      setStep("descanso");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Rosto ----------------
  const handleFace = async (descriptors: number[][]) => {
    if (!company) return;
    // Três leituras do mesmo rosto: se não baterem entre si, a imagem estava ruim
    if (!readingsAgree(descriptors)) {
      announceFaceNotFound();
      const fails = faceFails + 1;
      if (fails >= MAX_FACE_TRIES) {
        setFaceFails(0);
        goToCpfFallback("Rosto não reconhecido.");
        return;
      }
      setFaceFails(fails);
      setFaceFailed("Leitura instável. Fique parado, de frente para a câmera.");
      return;
    }
    const d = averageDescriptor(descriptors);
    setBusy(true);
    try {
      const { data, error } = await kioskRpc("kiosk_identify_by_face", { p_company_id: company.id, p_descriptor: d });
      if (error) throw new Error(rpcError(error));
      const res = data as { ok: boolean; name?: string; punches?: Punch[]; message?: string; reason?: string };
      if (!res?.ok) {
        announceFaceNotFound();
        if (res?.reason === "no_enrollments") {
          setFaceUnavailable(res.message || "Nenhuma biometria cadastrada.");
          goToCpfFallback();
          return;
        }
        const fails = faceFails + 1;
        if (fails >= MAX_FACE_TRIES) {
          setFaceFails(0);
          goToCpfFallback("Rosto não reconhecido.");
          return;
        }
        setFaceFails(fails);
        setFaceFailed(res?.message || "Rosto não reconhecido.");
        return;
      }
      setAuth({ kind: "face", descriptor: d });
      setEmployeeName(res.name || "");
      // Fala o nome para a pessoa perceber se foi identificada errado
      if (res.name) speak(res.name.split(" ")[0]);
      setTodayPunches(res.punches || []);
      setStep("ponto");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFaceFailed(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleCameraError = (message: string) => {
    setFaceUnavailable(message);
    goToCpfFallback();
  };

  // ---------------- Matrícula + CPF ----------------
  const handleCode = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setCpf3("");
    setStep("cpf");
  };

  const handleCpf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!company || cpf3.length !== 3) return;
    setBusy(true);
    try {
      const { data, error } = await kioskRpc("kiosk_identify_employee", {
        p_company_id: company.id,
        p_code: code.trim(),
        p_cpf3: cpf3,
      });
      if (error) throw new Error(rpcError(error));
      const res = data as { ok: boolean; name?: string; punches?: Punch[] };
      if (!res?.ok) {
        playErrorSound();
        toast.error("Matrícula ou CPF não conferem.", { description: "Após 5 tentativas erradas a matrícula fica bloqueada por 15 minutos." });
        setCpf3("");
        return;
      }
      setAuth({ kind: "cpf", code: code.trim(), cpf3 });
      setEmployeeName(res.name || "");
      setTodayPunches(res.punches || []);
      setStep("ponto");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Batida ----------------
  const handlePunch = async (type: PunchType) => {
    if (!company || !auth) return;
    setBusy(true);
    try {
      const { data, error } = auth.kind === "face"
        ? await kioskRpc("kiosk_register_punch_face", {
            p_company_id: company.id,
            p_descriptor: auth.descriptor,
            p_type: type,
            p_device: DEVICE(),
          })
        : await kioskRpc("kiosk_register_punch", {
            p_company_id: company.id,
            p_code: auth.code,
            p_cpf3: auth.cpf3,
            p_type: type,
            p_device: DEVICE(),
          });
      if (error) throw new Error(rpcError(error));
      const res = data as { ok: boolean; timestamp?: string; message?: string };
      if (!res?.ok || !res.timestamp) throw new Error(res?.message || "Não foi possível registrar o ponto.");
      const punch: Punch = { type, timestamp: res.timestamp };
      setTodayPunches((p) => [...p, punch]);
      setLastPunch(punch);
      setStep("sucesso");
      playSuccessSound();
      toast.success(`${TYPE_LABELS[type]} registrada às ${hhmm(res.timestamp)}`, { description: "Registro salvo com sucesso!" });
      resetTimer.current = setTimeout(resetEmployee, RESET_AFTER_MS);
    } catch (err) {
      playErrorSound();
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const punchButtons: { type: PunchType; icon: React.ElementType; label: string; color: string }[] = [
    { type: "entrada", icon: LogIn, label: "Entrada", color: "bg-success hover:bg-success/90" },
    { type: "intervalo", icon: Coffee, label: "Intervalo", color: "bg-warning hover:bg-warning/90 text-warning-foreground" },
    { type: "retorno", icon: Coffee, label: "Retorno", color: "bg-info hover:bg-info/90" },
    { type: "saida", icon: LogOut, label: "Saída", color: "bg-destructive hover:bg-destructive/90" },
  ];

  const suggestion = suggestedType(todayPunches);

  const StepHeader = ({ icon: Icon, title, subtitle }: { icon: React.ElementType; title: string; subtitle: string }) => (
    <div className="text-center mb-6">
      <div className="h-16 w-16 gradient-primary rounded-full flex items-center justify-center mx-auto mb-4">
        <Icon className="h-8 w-8 text-primary-foreground" />
      </div>
      <h2 className="text-xl font-semibold text-foreground">{title}</h2>
      <p className="text-muted-foreground">{subtitle}</p>
    </div>
  );

  return (
    <div className="min-h-screen gradient-hero flex flex-col">
      {/* Header */}
      <header className="p-4 md:p-6 flex justify-between items-center">
        <Link to="/" className="flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="h-5 w-5" />
          <span className="hidden sm:inline">Voltar</span>
        </Link>
        <Logo size="md" />
        <div className="w-20" />
      </header>

      {/* Main Content */}
      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-lg">
          {/* Clock Display */}
          <div className={`text-center animate-fade-in ${step === "face" ? "mb-4" : "mb-8"}`}>
            <div className={`font-bold text-foreground clock-display mb-2 ${step === "face" ? "text-5xl md:text-6xl" : "text-6xl md:text-8xl"}`}>
              {formatTime(currentTime)}
            </div>
            <p className="text-lg text-muted-foreground capitalize">{formatDate(currentTime)}</p>
          </div>

          {/* Empresa identificada */}
          {company && step !== "empresa" && (
            <div className="flex items-center justify-center gap-2 mb-3 text-sm text-muted-foreground">
              <Building2 className="h-4 w-4" />
              <span className="font-medium text-foreground">{company.name}</span>
              <button type="button" onClick={changeCompany} className="underline hover:text-foreground">
                trocar
              </button>
            </div>
          )}

          {/* Card */}
          <div className="glass-card p-6 md:p-8 animate-fade-in-up">
            {step === "empresa" && (
              <form onSubmit={handleCompany} className="space-y-6">
                <StepHeader icon={Building2} title="Identificação da Empresa" subtitle="Digite o CNPJ da empresa. Fica salvo neste aparelho por 30 dias." />
                <Input
                  type="text"
                  inputMode="numeric"
                  placeholder="00.000.000/0000-00"
                  value={cnpj}
                  onChange={(e) => setCnpj(maskCnpj(e.target.value))}
                  className="text-center text-lg h-14 font-mono"
                  autoFocus
                />
                <Button type="submit" variant="clock" className="w-full" disabled={busy || cnpj.replace(/\D/g, "").length !== 14}>
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Building2 className="h-5 w-5" />}
                  Identificar empresa
                </Button>
              </form>
            )}

            {step === "descanso" && (
              <div className="space-y-4">
                <button
                  type="button"
                  onClick={wakeUp}
                  className="w-full rounded-2xl border-2 border-dashed border-primary/40 bg-primary/5 px-6 py-12 text-center transition hover:bg-primary/10 active:scale-[0.99] focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/40"
                >
                  <div className="h-20 w-20 gradient-primary rounded-full flex items-center justify-center mx-auto mb-5 animate-pulse">
                    <ScanFace className="h-10 w-10 text-primary-foreground" />
                  </div>
                  <p className="text-2xl font-semibold text-foreground">Toque para bater o ponto</p>
                  <p className="mt-1 text-muted-foreground">
                    {faceUnavailable ? "Identificação por matrícula e CPF" : "A câmera só liga depois do toque"}
                  </p>
                </button>
                {!faceUnavailable && (
                  <Button type="button" variant="ghost" className="w-full" onClick={() => { unlockKioskAudio(); goToCpfFallback(); }}>
                    <KeyRound className="h-4 w-4" />
                    Usar matrícula e CPF
                  </Button>
                )}
              </div>
            )}

            {step === "face" && (
              <div className="space-y-4">
                <div className="text-center">
                  <h2 className="text-xl font-semibold text-foreground">Bata o ponto pelo rosto</h2>
                  <p className="text-muted-foreground">Olhe para a câmera</p>
                </div>
                {faceFailed ? (
                  <div className="text-center space-y-3 py-4">
                    <ScanFace className="h-12 w-12 text-destructive mx-auto" />
                    <p className="font-medium text-foreground">{faceFailed}</p>
                    <p className="text-sm text-muted-foreground">
                      Fique de frente, sem boné ou óculos escuros, com boa luz. Tentativa {faceFails} de {MAX_FACE_TRIES}.
                    </p>
                    <Button type="button" variant="clock" className="w-full" onClick={() => { setFaceFailed(null); setFaceTry((t) => t + 1); }}>
                      <ScanFace className="h-5 w-5" />
                      Tentar de novo
                    </Button>
                  </div>
                ) : busy ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-muted-foreground">
                    <Loader2 className="h-8 w-8 animate-spin" />
                    <span>Identificando...</span>
                  </div>
                ) : (
                  <FaceCapture key={faceTry} samples={3} readingsPerSample={2} onDone={handleFace} onError={handleCameraError} />
                )}
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" className="flex-1" onClick={resetEmployee} disabled={busy}>
                    Cancelar
                  </Button>
                  <Button type="button" variant="outline" className="flex-1" onClick={() => goToCpfFallback()} disabled={busy}>
                    <KeyRound className="h-4 w-4" />
                    Matrícula e CPF
                  </Button>
                </div>
              </div>
            )}

            {step === "matricula" && (
              <form onSubmit={handleCode} className="space-y-6">
                <StepHeader icon={User} title="Identificação" subtitle="Digite sua matrícula para registrar o ponto" />
                {faceUnavailable && (
                  <p className="text-xs text-center text-muted-foreground -mt-3">Biometria indisponível: {faceUnavailable}</p>
                )}
                <Input
                  type="text"
                  inputMode="numeric"
                  placeholder="Matrícula"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\s/g, "").slice(0, 20))}
                  className="text-center text-lg h-14 font-mono"
                  autoFocus
                />
                <Button type="submit" variant="clock" className="w-full" disabled={!code.trim()}>
                  <Clock className="h-5 w-5" />
                  Continuar
                </Button>
                {!faceUnavailable ? (
                  <Button type="button" variant="ghost" className="w-full" onClick={wakeUp}>
                    <ScanFace className="h-4 w-4" />
                    Voltar para o reconhecimento facial
                  </Button>
                ) : (
                  <Button type="button" variant="ghost" className="w-full" onClick={() => { setFaceUnavailable(null); setFaceTry((t) => t + 1); setStep("face"); }}>
                    <ScanFace className="h-4 w-4" />
                    Tentar a câmera de novo
                  </Button>
                )}
              </form>
            )}

            {step === "cpf" && (
              <form onSubmit={handleCpf} className="space-y-6">
                <StepHeader icon={KeyRound} title="Confirmação" subtitle={`Matrícula ${code}: digite os 3 primeiros dígitos do seu CPF`} />
                <Input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="•••"
                  maxLength={3}
                  value={cpf3}
                  onChange={(e) => setCpf3(e.target.value.replace(/\D/g, "").slice(0, 3))}
                  className="text-center text-2xl h-14 font-mono tracking-[0.5em]"
                  autoFocus
                />
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" className="flex-1" onClick={() => { setCpf3(""); setStep("matricula"); }} disabled={busy}>
                    Voltar
                  </Button>
                  <Button type="submit" variant="clock" className="flex-1" disabled={busy || cpf3.length !== 3}>
                    {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <CheckCircle className="h-5 w-5" />}
                    Confirmar
                  </Button>
                </div>
              </form>
            )}

            {step === "ponto" && (
              <div className="space-y-6">
                <div className="text-center">
                  <p className="text-sm text-muted-foreground">
                    {auth?.kind === "face" ? "Identificado pelo rosto" : "Funcionário identificado"}
                  </p>
                  <h2 className="text-2xl font-bold text-foreground">{employeeName}</h2>
                  {auth?.kind === "face" && (
                    <p className="text-sm font-medium text-warning">Confira se é você antes de marcar.</p>
                  )}
                </div>

                <div className="bg-secondary/50 rounded-lg p-4">
                  <p className="text-sm text-muted-foreground mb-2">Registros de hoje:</p>
                  {todayPunches.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {todayPunches.map((punch, index) => (
                        <span key={index} className="px-3 py-1 bg-card rounded-full text-sm font-medium">
                          {SHORT_LABELS[punch.type] || punch.type}: {hhmm(punch.timestamp)}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm">Nenhum registro hoje.</p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {punchButtons.map((btn) => (
                    <Button
                      key={btn.type}
                      onClick={() => handlePunch(btn.type)}
                      disabled={busy}
                      className={`h-20 flex flex-col gap-1 ${btn.color} text-primary-foreground ${btn.type === suggestion ? "ring-4 ring-primary/60 ring-offset-2" : "opacity-80"}`}
                    >
                      <btn.icon className="h-6 w-6" />
                      <span className="text-sm font-semibold">{btn.label}</span>
                      {btn.type === suggestion && <span className="text-[10px] uppercase tracking-wide">sugerido</span>}
                    </Button>
                  ))}
                </div>

                {auth?.kind === "face" ? (
                  <div className="flex gap-2">
                    <Button variant="ghost" className="flex-1" onClick={resetEmployee} disabled={busy}>
                      Cancelar
                    </Button>
                    <Button variant="outline" className="flex-1 border-destructive text-destructive" onClick={() => { setAuth(null); goToCpfFallback(); }} disabled={busy}>
                      Não sou eu
                    </Button>
                  </div>
                ) : (
                  <Button variant="ghost" className="w-full" onClick={resetEmployee} disabled={busy}>
                    Cancelar
                  </Button>
                )}
              </div>
            )}

            {step === "sucesso" && lastPunch && (
              <div className="text-center py-8 animate-scale-in">
                <div className="h-20 w-20 bg-success rounded-full flex items-center justify-center mx-auto mb-6">
                  <CheckCircle className="h-10 w-10 text-success-foreground" />
                </div>
                <h2 className="text-2xl font-bold text-foreground mb-2">Ponto Registrado!</h2>
                <p className="text-lg text-muted-foreground">
                  {TYPE_LABELS[lastPunch.type]}
                  {" às "}
                  <span className="font-semibold text-foreground">{hhmm(lastPunch.timestamp)}</span>
                </p>
                <p className="text-muted-foreground mt-2">{employeeName}</p>
              </div>
            )}
          </div>

          {/* Footer info */}
          <div className="text-center mt-6 text-sm text-muted-foreground">
            <p>Sistema em conformidade com a Portaria 671/2021</p>
          </div>
        </div>
      </main>
    </div>
  );
};

export default ClockIn;
