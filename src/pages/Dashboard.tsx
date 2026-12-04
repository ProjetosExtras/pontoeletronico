import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Users, Clock, AlertTriangle, FileText, Loader2, Timer, UserX, RefreshCw, HelpCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { startOfDay, endOfDay, format } from "date-fns";
import { Link } from "react-router-dom";
import { loadDailySummary, type DailySummary, type EmployeeDayStatus } from "@/utils/dailyStatus";

const fmtMin = (mins: number) => {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}` : `${m} min`;
};

type ModalKind = "atrasos" | "faltas" | "classificar" | null;

const Dashboard = () => {
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({
    employees: 0,
    clockInsToday: 0,
    inconsistencies: 0,
    pendingReports: 0
  });
  const [daily, setDaily] = useState<DailySummary | null>(null);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);

  useEffect(() => {
    fetchStats();
    fetchDaily();
  }, []);

  const fetchDaily = async () => {
    setDailyLoading(true);
    try {
      setDaily(await loadDailySummary());
      setDailyError(null);
    } catch (error) {
      console.error("Error fetching daily summary:", error);
      setDailyError(error instanceof Error ? error.message : String((error as { message?: string })?.message || error));
    } finally {
      setDailyLoading(false);
    }
  };

  const fetchStats = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', user?.id).single();

      if (!profile?.company_id) return;

      const { count: employeeCount } = await supabase
        .from('employees')
        .select('*', { count: 'exact', head: true })
        .eq('company_id', profile.company_id);

      const todayStart = startOfDay(new Date()).toISOString();
      const todayEnd = endOfDay(new Date()).toISOString();

      const { count: clockInCount } = await supabase
        .from('time_entries')
        .select('*', { count: 'exact', head: true })
        .eq('company_id', profile.company_id)
        .gte('timestamp', todayStart)
        .lte('timestamp', todayEnd);

      const isEndOfMonth = new Date().getDate() > 25;

      setStats({
        employees: employeeCount || 0,
        clockInsToday: clockInCount || 0,
        inconsistencies: 0,
        pendingReports: isEndOfMonth ? 1 : 0
      });

    } catch (error) {
      console.error("Error fetching dashboard stats:", error);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
      return (
          <DashboardLayout>
              <div className="flex justify-center items-center h-64">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
              </div>
          </DashboardLayout>
      )
  }

  const totalLateMinutes = daily?.late.reduce((a, r) => a + r.lateMinutes, 0) || 0;
  const withoutPunch = daily?.late.filter((r) => r.kind === "sem_marcacao").length || 0;
  const modalRows: EmployeeDayStatus[] =
    modal === "atrasos" ? daily?.late || [] : modal === "faltas" ? daily?.absent || [] : modal === "classificar" ? daily?.toClassify || [] : [];

  const DailyCard = ({
    title, value, hint, icon, tone, onClick,
  }: { title: string; value: number | string; hint: string; icon: React.ReactNode; tone: string; onClick: () => void }) => (
    <Card
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
      className={`cursor-pointer transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`}
    >
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
        {icon}
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{dailyLoading && !daily ? <Loader2 className="h-5 w-5 animate-spin" /> : value}</div>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );

  return (
    <DashboardLayout>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total de Funcionários</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.employees}</div>
            <p className="text-xs text-muted-foreground">Ativos na plataforma</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Pontos Hoje</CardTitle>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.clockInsToday}</div>
            <p className="text-xs text-muted-foreground">{format(new Date(), 'dd/MM/yyyy')}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Inconsistências</CardTitle>
            <AlertTriangle className="h-4 w-4 text-amber-500" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.inconsistencies}</div>
            <p className="text-xs text-muted-foreground">Requer atenção</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Relatórios Pendentes</CardTitle>
            <FileText className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.pendingReports}</div>
            <p className="text-xs text-muted-foreground">Fechamento do mês</p>
          </CardContent>
        </Card>
      </div>

      <div className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h2 className="text-xl font-semibold">Hoje, {format(new Date(), 'dd/MM/yyyy')}</h2>
            <p className="text-sm text-muted-foreground">
              {daily
                ? `${daily.scheduled} funcionário${daily.scheduled === 1 ? '' : 's'} com jornada prevista hoje. Tolerância: ${daily.toleranceMinutes} min. Clique num quadro para ver quem.`
                : 'Atrasos e faltas do dia, pelas regras do sistema.'}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={fetchDaily} disabled={dailyLoading}>
            {dailyLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Atualizar
          </Button>
        </div>
        {dailyError && <p className="text-sm text-destructive mb-3">Não foi possível calcular o dia: {dailyError}</p>}
        <div className={`grid gap-4 md:grid-cols-2 ${daily?.rules.flexibilizacao_dias ? 'lg:grid-cols-3' : ''}`}>
          <DailyCard
            title="Atrasos hoje"
            value={daily?.late.length ?? 0}
            hint={daily && daily.late.length > 0
              ? `${fmtMin(totalLateMinutes)} no total${withoutPunch > 0 ? ` · ${withoutPunch} ainda sem marcação` : ''}`
              : 'Nenhum funcionário atrasado'}
            icon={<Timer className="h-4 w-4 text-amber-500" />}
            tone={daily && daily.late.length > 0 ? 'border-amber-300' : ''}
            onClick={() => setModal("atrasos")}
          />
          <DailyCard
            title="Faltas hoje"
            value={daily?.absent.length ?? 0}
            hint={daily && daily.absent.length > 0 ? 'Jornada prevista terminou sem nenhuma marcação' : 'Nenhuma falta identificada'}
            icon={<UserX className="h-4 w-4 text-red-500" />}
            tone={daily && daily.absent.length > 0 ? 'border-red-300' : ''}
            onClick={() => setModal("faltas")}
          />
          {daily?.rules.flexibilizacao_dias && (
            <DailyCard
              title="A classificar hoje"
              value={daily.toClassify.length}
              hint="Dia previsto sem marcação: folga ou falta"
              icon={<HelpCircle className="h-4 w-4 text-muted-foreground" />}
              tone=""
              onClick={() => setModal("classificar")}
            />
          )}
        </div>
      </div>

      <Dialog open={modal !== null} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {modal === "atrasos" ? "Atrasos de hoje" : modal === "faltas" ? "Faltas de hoje" : "Dias a classificar hoje"}
            </DialogTitle>
            <DialogDescription>
              {modal === "atrasos"
                ? `Entrada depois do horário previsto, além da tolerância de ${daily?.toleranceMinutes ?? 0} min (passou da tolerância, conta o atraso todo). "Sem marcação" é quem ainda não bateu o ponto e já passou do horário.`
                : modal === "faltas"
                ? "Funcionários com jornada prevista hoje que não marcaram ponto e cuja jornada já terminou, sem abono nem feriado."
                : "Com a flexibilização dos dias ligada, o dia previsto sem marcação não vira falta sozinho: classifique como folga ou falta em Registros de Ponto."}
            </DialogDescription>
          </DialogHeader>
          {modalRows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Ninguém nesta lista hoje.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Funcionário</TableHead>
                  <TableHead>Previsto</TableHead>
                  {modal === "atrasos" && <TableHead>Entrada</TableHead>}
                  <TableHead className="text-right">{modal === "atrasos" ? "Atraso" : "Carga do dia"}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {modalRows.map((r) => (
                  <TableRow key={r.employeeId}>
                    <TableCell>
                      <span className="font-medium">{r.name}</span>
                      {r.code && <span className="text-xs text-muted-foreground ml-1">(cód. {r.code})</span>}
                    </TableCell>
                    <TableCell className="tabular-nums">{r.expectedStart}</TableCell>
                    {modal === "atrasos" && (
                      <TableCell className="tabular-nums">
                        {r.firstEntry ?? <Badge variant="outline" className="border-red-300 text-red-700">Sem marcação</Badge>}
                      </TableCell>
                    )}
                    <TableCell className="text-right tabular-nums font-medium">
                      {modal === "atrasos" ? fmtMin(r.lateMinutes) : fmtMin(r.expectedMinutes)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {modal === "atrasos" && modalRows.length > 0 && (
            <p className="text-sm text-right">Total: <strong>{fmtMin(totalLateMinutes)}</strong></p>
          )}
        </DialogContent>
      </Dialog>

      <div className="mt-8">
        <h2 className="text-xl font-semibold mb-4">Acesso Rápido</h2>
        <div className="grid gap-4 md:grid-cols-2">
            <Link to="/dashboard/funcionarios">
                <Card className="hover:bg-slate-50 cursor-pointer transition-colors h-full">
                    <CardHeader>
                        <CardTitle>Cadastro de Funcionários</CardTitle>
                    </CardHeader>
                    <CardContent>
                        Adicione novos colaboradores e gerencie dados contratuais.
                    </CardContent>
                </Card>
            </Link>
            <Link to="/dashboard/pontos">
                <Card className="hover:bg-slate-50 cursor-pointer transition-colors h-full">
                    <CardHeader>
                        <CardTitle>Espelho de Ponto</CardTitle>
                    </CardHeader>
                    <CardContent>
                        Visualize e corrija marcações de ponto.
                    </CardContent>
                </Card>
            </Link>
        </div>
      </div>
    </DashboardLayout>
  );
};

export default Dashboard;
