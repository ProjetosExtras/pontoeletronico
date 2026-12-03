import { HelpTip } from "@/components/dashboard/HelpTip";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";

const formSchema = z.object({
  name: z.string().min(2, "Nome deve ter pelo menos 2 caracteres"),
  type: z.enum(["weekly", "12x36"]),
  // Campos auxiliares para construção do JSON
  start_time_12x36: z.string().optional(),
  end_time_12x36: z.string().optional(),
  // JSON final validado
  schedule_json: z.any().optional(),
});

interface WorkShiftDialogProps {
  onSuccess: () => void;
  shiftToEdit?: any;
  trigger?: React.ReactNode;
}

const DAYS_OF_WEEK = [
  { id: "1", label: "Segunda" },
  { id: "2", label: "Terça" },
  { id: "3", label: "Quarta" },
  { id: "4", label: "Quinta" },
  { id: "5", label: "Sexta" },
  { id: "6", label: "Sábado" },
  { id: "0", label: "Domingo" },
];

export function WorkShiftDialog({ onSuccess, shiftToEdit, trigger }: WorkShiftDialogProps) {
  const [open, setOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // Estado local para gerenciar a grade semanal
  const [weeklySchedule, setWeeklySchedule] = useState<Record<string, { start: string; end: string; active: boolean }>>(() => {
    const initial: any = {};
    DAYS_OF_WEEK.forEach(day => {
      initial[day.id] = { start: "08:00", end: "17:00", active: true };
    });
    return initial;
  });
  // Estado para dias ativos na escala 12x36 (opcional)
  const [twelveByThirtySixDays, setTwelveByThirtySixDays] = useState<Record<string, boolean>>(() => {
    const initial: any = {};
    DAYS_OF_WEEK.forEach(day => {
      initial[day.id] = false;
    });
    return initial;
  });

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: "",
      type: "weekly",
      start_time_12x36: "07:00",
      end_time_12x36: "19:00",
    },
  });

  // Carregar dados se for edição ou resetar ao abrir
  useEffect(() => {
    if (shiftToEdit) {
      form.reset({
        name: shiftToEdit.name,
        type: shiftToEdit.type,
      });
      
      if (shiftToEdit.type === 'weekly') {
        const savedSchedule = shiftToEdit.schedule_json || {};
        const newSchedule: any = {};
        DAYS_OF_WEEK.forEach(day => {
          if (savedSchedule[day.id]) {
            newSchedule[day.id] = { ...savedSchedule[day.id], active: true };
          } else {
             newSchedule[day.id] = { start: "08:00", end: "17:00", active: false };
          }
        });
        setWeeklySchedule(newSchedule);
      } else if (shiftToEdit.type === '12x36') {
         const savedSchedule = shiftToEdit.schedule_json || {};
         form.setValue('start_time_12x36', savedSchedule.start || "07:00");
         form.setValue('end_time_12x36', savedSchedule.end || "19:00");
         const newDays: any = {};
         const savedDays = savedSchedule.days || [];
         DAYS_OF_WEEK.forEach(day => {
           newDays[day.id] = savedDays.includes(day.id);
         });
         setTwelveByThirtySixDays(newDays);
      }
    } else if (open) {
        // Resetar se for nova escala
        form.reset({ name: "", type: "weekly", start_time_12x36: "07:00", end_time_12x36: "19:00" });
        const initial: any = {};
        DAYS_OF_WEEK.forEach(day => {
          const isWeekend = day.id === '0' || day.id === '6';
          initial[day.id] = { start: "08:00", end: "17:00", active: !isWeekend };
        });
        setWeeklySchedule(initial);
        const initialDays: any = {};
        DAYS_OF_WEEK.forEach(day => {
          initialDays[day.id] = false;
        });
        setTwelveByThirtySixDays(initialDays);
    }
  }, [shiftToEdit, form, open]);

  const shiftType = form.watch("type");

  async function onSubmit(values: z.infer<typeof formSchema>) {
    setIsLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Usuário não autenticado");

      // Montar o JSON de agendamento
      let schedule_json: Record<string, unknown> = {};

      if (values.type === '12x36') {
        const activeDays = DAYS_OF_WEEK
          .filter(day => twelveByThirtySixDays[day.id])
          .map(day => day.id);
        schedule_json = {
          start: values.start_time_12x36,
          end: values.end_time_12x36,
          ...(activeDays.length > 0 ? { days: activeDays } : {})
        };
      } else {
        // Filtrar apenas dias ativos
        Object.entries(weeklySchedule).forEach(([day, config]) => {
          if (config.active) {
            schedule_json[day] = { start: config.start, end: config.end };
          }
        });
      }

      // Buscar company_id do usuário logado
      const { data: profile } = await supabase
        .from('profiles')
        .select('company_id')
        .eq('id', user.id)
        .single();

      if (!profile?.company_id) throw new Error("Empresa não encontrada");

      const payload = {
        name: values.name,
        type: values.type,
        schedule_json: schedule_json,
        company_id: profile.company_id
      };

      let error;
      if (shiftToEdit) {
        const { error: updateError } = await supabase
          .from("work_shifts")
          .update(payload)
          .eq("id", shiftToEdit.id);
        error = updateError;
      } else {
        const { error: insertError } = await supabase
          .from("work_shifts")
          .insert([payload]);
        error = insertError;
      }

      if (error) throw error;

      toast.success(shiftToEdit ? "Escala atualizada!" : "Escala criada!");
      setOpen(false);
      form.reset();
      onSuccess();
    } catch (error: any) {
      toast.error("Erro ao salvar escala: " + error.message);
    } finally {
      setIsLoading(false);
    }
  }

  const updateDay = (dayId: string, field: 'start' | 'end' | 'active', value: any) => {
    setWeeklySchedule(prev => ({
      ...prev,
      [dayId]: { ...prev[dayId], [field]: value }
    }));
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger || (
          <Button>
            <Plus className="mr-2 h-4 w-4" /> Nova Escala
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{shiftToEdit ? "Editar Escala" : "Nova Escala"}</DialogTitle>
          <DialogDescription>
            Defina os horários de trabalho para esta escala.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Nome da Escala</FormLabel>
                    <FormControl>
                      <Input placeholder="Ex: Administrativo" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="type"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1">Tipo <HelpTip text="Semanal: horário por dia da semana. 12x36: 12h de trabalho e 36h de descanso." /></FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Selecione o tipo" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="weekly">Semanal (Dias Fixos)</SelectItem>
                        <SelectItem value="12x36">12x36 (Revezamento)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {shiftType === '12x36' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4 p-4 border rounded-md bg-muted/20">
                  <FormField
                    control={form.control}
                    name="start_time_12x36"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Horário Entrada</FormLabel>
                        <FormControl>
                          <Input type="time" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="end_time_12x36"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Horário Saída</FormLabel>
                        <FormControl>
                          <Input type="time" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="space-y-2 border rounded-md p-4">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-medium text-sm">Dias da Semana (Opcional)</h3>
                    <span className="text-xs text-muted-foreground">
                      Deixe sem marcar para usar o padrão de revezamento automático
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    {DAYS_OF_WEEK.map((day) => (
                      <div key={day.id} className="flex items-center space-x-2 p-2 rounded-md hover:bg-muted/30 transition-colors">
                        <Checkbox 
                          id={`12x36-day-${day.id}`}
                          checked={twelveByThirtySixDays[day.id]} 
                          onCheckedChange={(checked) => 
                            setTwelveByThirtySixDays(prev => ({
                              ...prev,
                              [day.id]: checked === true
                            }))
                          }
                        />
                        <label 
                          htmlFor={`12x36-day-${day.id}`}
                          className={`text-sm cursor-pointer select-none ${twelveByThirtySixDays[day.id] ? "font-medium" : "text-muted-foreground"}`}
                        >
                          {day.label}
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {shiftType === 'weekly' && (
              <div className="space-y-2 border rounded-md p-4">
                <h3 className="font-medium text-sm mb-2">Horários por Dia da Semana</h3>
                {DAYS_OF_WEEK.map((day) => (
                  <div key={day.id} className="flex items-center space-x-4 py-2 border-b last:border-0">
                    <div className="w-32 flex items-center space-x-2">
                      <Checkbox 
                        checked={weeklySchedule[day.id]?.active} 
                        onCheckedChange={(checked) => updateDay(day.id, 'active', checked)}
                      />
                      <span className={weeklySchedule[day.id]?.active ? "font-medium" : "text-muted-foreground"}>
                        {day.label}
                      </span>
                    </div>
                    
                    {weeklySchedule[day.id]?.active && (
                      <>
                        <div className="flex items-center space-x-2">
                          <span className="text-xs text-muted-foreground">Entrada:</span>
                          <Input 
                            type="time" 
                            className="w-24 h-8" 
                            value={weeklySchedule[day.id]?.start}
                            onChange={(e) => updateDay(day.id, 'start', e.target.value)}
                          />
                        </div>
                        <div className="flex items-center space-x-2">
                          <span className="text-xs text-muted-foreground">Saída:</span>
                          <Input 
                            type="time" 
                            className="w-24 h-8" 
                            value={weeklySchedule[day.id]?.end}
                            onChange={(e) => updateDay(day.id, 'end', e.target.value)}
                          />
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isLoading}>
                {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Salvar Escala
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
