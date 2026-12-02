import { useEffect, useRef, useState } from "react";
import { Loader2, ScanFace } from "lucide-react";
import { averageDescriptor, cameraErrorMessage, loadFaceApi, readFace, startCamera, stopCamera } from "@/utils/faceBiometrics";

interface FaceCaptureProps {
  /** Quantas amostras coletar (1 na verificação, 3 ou mais no cadastro). */
  samples?: number;
  /** Leituras seguidas com rosto que formam uma amostra. */
  readingsPerSample?: number;
  /** Dicas mostradas entre as amostras (ex.: "vire um pouco o rosto"). */
  hints?: string[];
  onDone: (descriptors: number[][]) => void;
  onError?: (message: string) => void;
  className?: string;
}

/**
 * Abre a câmera, espera um único rosto nítido e devolve os descritores.
 * Para recomeçar, remonte o componente (mude a prop key).
 */
export default function FaceCapture({ samples = 1, readingsPerSample = 3, hints = [], onDone, onError, className }: FaceCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [status, setStatus] = useState("Abrindo a câmera...");
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState(0);
  const [faceOk, setFaceOk] = useState(false);
  const doneRef = useRef(onDone);
  const errorRef = useRef(onError);
  const hintsRef = useRef(hints);
  hintsRef.current = hints;
  doneRef.current = onDone;
  errorRef.current = onError;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    const run = async () => {
      const video = videoRef.current;
      if (!video) return;
      try {
        stream = await startCamera(video);
        if (cancelled) return;
        setStatus("Carregando reconhecimento facial...");
        await loadFaceApi();
        if (cancelled) return;
        setReady(true);

        const collected: number[][] = [];
        let readings: number[][] = [];
        let misses = 0;
        while (!cancelled && collected.length < samples) {
          const hint = hintsRef.current[collected.length];
          const r = await readFace(video);
          if (cancelled) return;
          if (r) {
            misses = 0;
            setFaceOk(true);
            readings.push(r.descriptor);
            setStatus(hint ? `${hint} Mantenha o rosto parado...` : "Mantenha o rosto parado...");
            if (readings.length >= readingsPerSample) {
              collected.push(averageDescriptor(readings));
              readings = [];
              setProgress(collected.length);
              if (collected.length < samples) {
                setStatus(hintsRef.current[collected.length] || "Ótimo! Próxima captura...");
                await new Promise((res) => setTimeout(res, 900));
              }
            }
          } else {
            misses += 1;
            setFaceOk(false);
            if (misses >= 2) readings = [];
            setStatus(hint || "Posicione o rosto dentro do círculo, de frente e com boa luz.");
            await new Promise((res) => setTimeout(res, 150));
          }
        }
        if (!cancelled) {
          setStatus("Rosto capturado.");
          stopCamera(stream);
          stream = null;
          doneRef.current(collected);
        }
      } catch (e) {
        if (cancelled) return;
        const msg = cameraErrorMessage(e);
        setStatus(msg);
        errorRef.current?.(msg);
      }
    };
    run();

    return () => {
      cancelled = true;
      stopCamera(stream);
    };
  }, [samples, readingsPerSample]);

  return (
    <div className={className}>
      <div className="relative mx-auto aspect-[4/3] w-full max-w-sm overflow-hidden rounded-xl bg-black">
        <video ref={videoRef} playsInline muted className="h-full w-full -scale-x-100 object-cover" />
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className={`h-[75%] aspect-[3/4] rounded-[50%] border-4 transition-colors ${faceOk ? "border-green-400" : "border-white/70"}`}
            style={{ boxShadow: "0 0 0 9999px rgba(0,0,0,0.35)" }}
          />
        </div>
        {!ready && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-white" />
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground text-center">
        <ScanFace className="h-4 w-4 shrink-0" />
        <span>{status}</span>
      </div>
      {samples > 1 && (
        <div className="mt-2 flex justify-center gap-1.5">
          {Array.from({ length: samples }).map((_, i) => (
            <span key={i} className={`h-2 w-8 rounded-full ${i < progress ? "bg-green-500" : "bg-muted"}`} />
          ))}
        </div>
      )}
    </div>
  );
}
