// Sons e voz da tela de ponto (/ponto).
// Os sons são gerados pelo navegador (Web Audio), sem arquivos para baixar.
// Celulares só liberam som e voz depois de um toque na tela: chame unlockKioskAudio()
// no toque da tela de descanso.

let ctx: AudioContext | null = null;

const audioContext = () => {
    if (!ctx) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
};

/** Toca uma sequência de notas: [frequência Hz, início s, duração s]. */
const playNotes = (notes: [number, number, number][], type: OscillatorType, volume: number) => {
    try {
        const ac = audioContext();
        if (!ac) return;
        const now = ac.currentTime + 0.02;
        for (const [freq, start, dur] of notes) {
            const osc = ac.createOscillator();
            const gain = ac.createGain();
            osc.type = type;
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.0001, now + start);
            gain.gain.exponentialRampToValueAtTime(volume, now + start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
            osc.connect(gain).connect(ac.destination);
            osc.start(now + start);
            osc.stop(now + start + dur + 0.05);
        }
    } catch {
        // Sem som não impede a marcação
    }
};

/** Marcação concluída: dois tons subindo. */
export const playSuccessSound = () =>
    playNotes([[880, 0, 0.18], [1318.5, 0.15, 0.35]], 'sine', 0.35);

/** Erro: dois tons graves. */
export const playErrorSound = () =>
    playNotes([[330, 0, 0.18], [247, 0.2, 0.3]], 'square', 0.12);

const ptVoice = () => {
    const voices = window.speechSynthesis?.getVoices() ?? [];
    return voices.find((v) => v.lang === 'pt-BR') ?? voices.find((v) => v.lang?.toLowerCase().startsWith('pt')) ?? null;
};

/** Fala um texto em português (se o aparelho tiver voz). */
export const speak = (text: string) => {
    try {
        const synth = window.speechSynthesis;
        if (!synth) return;
        synth.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'pt-BR';
        const voice = ptVoice();
        if (voice) u.voice = voice;
        u.rate = 1;
        u.volume = 1;
        synth.speak(u);
    } catch {
        // Sem voz não impede a marcação
    }
};

/** Libera som e voz no celular; chamar dentro de um toque/clique. */
export const unlockKioskAudio = () => {
    audioContext();
    try {
        const synth = window.speechSynthesis;
        if (synth && !synth.speaking) {
            const u = new SpeechSynthesisUtterance(' ');
            u.volume = 0;
            synth.speak(u);
        }
        synth?.getVoices();
    } catch {
        // ignora
    }
};

/** Rosto não reconhecido: som de erro e a voz "Biometria não encontrada". */
export const announceFaceNotFound = () => {
    playErrorSound();
    setTimeout(() => speak('Biometria não encontrada'), 350);
};
