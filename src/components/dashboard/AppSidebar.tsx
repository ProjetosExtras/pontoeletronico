import { Calendar, Home, Inbox, Search, Settings, Users, FileText, Clock, LogOut, CalendarRange, CalendarCheck, CalendarDays, BarChart3, ShieldCheck, ScanFace } from "lucide-react"
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
} from "@/components/ui/sidebar"
import { Link, useLocation, useNavigate } from "react-router-dom"
import { supabase } from "@/lib/supabase"
import { toast } from "sonner"
import { Button } from "../ui/button"
import { Tip } from "./HelpTip"

// Menu items.
const items = [
  {
    title: "Visão Geral",
    tip: "Resumo: total de funcionários, pontos de hoje, inconsistências e acesso rápido.",
    url: "/dashboard",
    icon: Home,
  },
  {
    title: "Funcionários",
    tip: "Cadastro de funcionários: dados, matrícula, admissão, PIN e escala de cada um.",
    url: "/dashboard/funcionarios",
    icon: Users,
  },
  {
    title: "Biometria Facial",
    tip: "Cadastre o rosto de cada funcionário pela matrícula. A tela de ponto confere o rosto antes de registrar a batida.",
    url: "/dashboard/biometria",
    icon: ScanFace,
  },
  {
    title: "Escalas",
    tip: "Escalas de trabalho (semanal, 12x36) que podem ser atribuídas aos funcionários. Inclui a jornada flexível.",
    url: "/dashboard/escalas",
    icon: CalendarRange,
  },
  {
    title: "Escala Padrão",
    tip: "Escalas completas (semanais ou em ciclo) validadas pela CLT. O funcionário vinculado segue esta escala acima de qualquer outra.",
    url: "/dashboard/escala-padrao",
    icon: CalendarCheck,
  },
  {
    title: "Feriados",
    tip: "Feriados do ano. Aparecem na folha e, se dispensam o expediente, não geram falta.",
    url: "/dashboard/feriados",
    icon: CalendarDays,
  },
  {
    title: "Regras do Sistema",
    tip: "Veja e ligue/desligue as regras usadas na geração da folha de ponto.",
    url: "/dashboard/regras",
    icon: ShieldCheck,
  },
  {
    title: "Registros de Ponto",
    tip: "Batidas registradas: consultar, incluir, ajustar, abonar e importar.",
    url: "/dashboard/pontos",
    icon: Clock,
  },
  {
    title: "Gráficos de Jornada",
    tip: "Gráficos de horas por dia, intervalos e média semanal de cada funcionário.",
    url: "/dashboard/jornadas",
    icon: BarChart3,
  },
  {
    title: "Relatórios Fiscais",
    tip: "Gera espelho de ponto, AFD, AEJ e relatórios de horas extras e atrasos (Portaria 671).",
    url: "/dashboard/relatorios",
    icon: FileText,
  },
  {
    title: "Configurações",
    tip: "Dados cadastrais e endereço da empresa (saem no cabeçalho dos relatórios).",
    url: "/dashboard/configuracoes",
    icon: Settings,
  },
]

export function AppSidebar() {
  const location = useLocation();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await supabase.auth.signOut();
    toast.success("Logout realizado com sucesso");
    navigate("/login");
  };

  return (
    <Sidebar>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>PontoCrevin Admin</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <Tip text={item.tip} side="right">
                    <SidebarMenuButton asChild isActive={location.pathname === item.url}>
                      <Link to={item.url}>
                        <item.icon />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </Tip>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-4">
        <Tip text="Encerra a sessão neste navegador." side="right">
          <Button variant="outline" className="w-full justify-start" onClick={handleLogout}>
              <LogOut className="mr-2 h-4 w-4" />
              Sair
          </Button>
        </Tip>
      </SidebarFooter>
    </Sidebar>
  )
}
