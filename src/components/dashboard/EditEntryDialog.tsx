import { HelpTip } from "@/components/dashboard/HelpTip";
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
import { supabase } from "@/lib/supabase";
import { zodResolver } from "@hookform/resolvers/zod";
import { format } from "date-fns";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";

const formSchema = z.object({
  date: z.string().min(1, "Data é obrigatória"),
  time: z.string().optional(),
  type: z.string().min(1, "Tipo é obrigatório"),
  justification: z.string().optional(),
}).superRefine((data, ctx) => {
  if (data.type !== 'abono' && (!data.time || data.time.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Hora é obrigatória",
      path: ["time"],
    });
  }
});

type TimeEntry = {
  id: string;
  timestamp: string;
  type: string;
  justification?: string | null;
};

interface EditEntryDialogProps {
  entry: TimeEntry;
  onUpdate: () => void;
}

export function EditEntryDialog({ entry, onUpdate }: EditEntryDialogProps) {
  const [open, setOpen] = useState(false);
  const dateObj = new Date(entry.timestamp);

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      date: format(dateObj, "yyyy-MM-dd"),
      time: format(dateObj, "HH:mm"),
      type: entry.type,
      justification: entry.justification || "",
    },
  });

  const onSubmit = async (values: z.infer<typeof formSchema>) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const { data: profile } = await supabase.from('profiles').select('company_id').eq('id', user?.id).single();

      if (!profile?.company_id) {
         toast.error("Erro de permissão: Empresa não encontrada.");
         return;
      }

      const timeStr = values.time || "00:00";
      const newTimestamp = new Date(`${values.date}T${timeStr}:00`).toISOString();

      const { data, error } = await supabase
        .from("time_entries")
        .update({
          timestamp: newTimestamp,
          type: values.type,
          justification: values.justification,
          is_manual: true,
        })
        .eq("id", entry.id)
        .eq("company_id", profile.company_id) // Ensure we only update within company
        .select();

      if (error) throw error;

      if (!data || data.length === 0) {
        throw new Error("Nenhum registro atualizado. Verifique as permissões.");
      }

      toast.success("Marcação atualizada com sucesso!");
      setOpen(false);
      onUpdate();
    } catch (error) {
      console.error("Erro ao atualizar marcação:", error);
      toast.error("Erro ao atualizar marcação.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" title="Editar">
          <Pencil className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Editar Marcação</DialogTitle>
          <DialogDescription>
            Faça as alterações necessárias na marcação de ponto.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Data</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="time"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Hora</FormLabel>
                    <FormControl>
                      <Input type="time" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1">Tipo de Marcação <HelpTip text="Entrada, saída, intervalo, retorno ou abono. O abono cobre o dia inteiro e não gera falta." /></FormLabel>
                  <Select
                    onValueChange={field.onChange}
                    defaultValue={field.value}
                  >
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Selecione o tipo" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="entrada">Entrada</SelectItem>
                      <SelectItem value="saida">Saída</SelectItem>
                      <SelectItem value="intervalo">Intervalo</SelectItem>
                      <SelectItem value="retorno">Retorno</SelectItem>
                      <SelectItem value="abono">Abono / Justificativa</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="justification"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center gap-1">Justificativa / Observação <HelpTip text="Motivo do ajuste. Batidas ajustadas aparecem com (*) na folha, como exige a Portaria 671." /></FormLabel>
                  <FormControl>
                    <Input placeholder="Ex: Ajuste de horário, esquecimento..." {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button type="submit">Salvar Alterações</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
