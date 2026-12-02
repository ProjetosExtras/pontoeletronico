// Reconhecimento facial no navegador (face-api / TensorFlow.js).
// Só o descritor do rosto (128 números) sai do aparelho; a imagem não é enviada.
// A biblioteca e os modelos (public/models/face, ~7 MB) carregam só quando a câmera é usada.

type FaceApi = typeof import('@vladmandic/face-api');

const MODEL_URL = '/models/face';
let loading: Promise<FaceApi> | null = null;

export const loadFaceApi = (): Promise<FaceApi> => {
    if (!loading) {
        loading = (async () => {
            const faceapi = await import('@vladmandic/face-api');
            await (faceapi.tf as unknown as { ready?: () => Promise<void> }).ready?.();
            await Promise.all([
                faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
                faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
                faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
            ]);
            return faceapi;
        })().catch((e) => {
            loading = null;
            throw e;
        });
    }
    return loading;
};

export interface FaceReading {
    descriptor: number[];
    /** Confiança da detecção (0 a 1). */
    score: number;
    /** Caixa do rosto, em pixels do vídeo. */
    box: { x: number; y: number; width: number; height: number };
}

/** Lê um rosto do vídeo. null se não houver exatamente um rosto nítido. */
export const readFace = async (video: HTMLVideoElement): Promise<FaceReading | null> => {
    const faceapi = await loadFaceApi();
    if (!video.videoWidth) return null;
    const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
    const all = await faceapi.detectAllFaces(video, options).withFaceLandmarks().withFaceDescriptors();
    if (all.length !== 1) return null;
    const r = all[0];
    const { x, y, width, height } = r.detection.box;
    // Rosto muito pequeno (longe da câmera) dá leitura ruim
    if (width < video.videoWidth * 0.18) return null;
    return { descriptor: Array.from(r.descriptor), score: r.detection.score, box: { x, y, width, height } };
};

export const faceDistance = (a: number[], b: number[]) =>
    Math.sqrt(a.reduce((acc, v, i) => acc + (v - b[i]) ** 2, 0));

/** Média de várias leituras do mesmo rosto (mais estável que uma leitura só). */
export const averageDescriptor = (list: number[][]) =>
    list[0].map((_, i) => list.reduce((acc, d) => acc + d[i], 0) / list.length);

/** Mesmo limite usado no banco (face_match_threshold). */
export const FACE_MATCH_THRESHOLD = 0.5;

export const startCamera = async (video: HTMLVideoElement): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Este navegador não permite usar a câmera. Use HTTPS (ou localhost) e um navegador atualizado.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
    });
    video.srcObject = stream;
    await video.play();
    return stream;
};

export const stopCamera = (stream: MediaStream | null | undefined) => {
    stream?.getTracks().forEach((t) => t.stop());
};

export const cameraErrorMessage = (e: unknown) => {
    const name = (e as { name?: string })?.name;
    if (name === 'NotAllowedError') return 'Permissão da câmera negada. Libere a câmera nas configurações do navegador.';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhuma câmera encontrada neste aparelho.';
    if (name === 'NotReadableError') return 'A câmera está em uso por outro programa.';
    return e instanceof Error ? e.message : String(e);
};
