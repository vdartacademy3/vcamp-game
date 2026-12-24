export interface TranscriptionResult {
  text: string;
  language?: string;
  duration?: number;
}

/**
 * Captures speech directly via browser/Electron SpeechRecognition without sending
 * audio binaries or API keys to external third-party cloud providers.
 */
export class LocalSpeechCaptureService {
  private recognition: any = null;
  private transcriptParts: string[] = [];
  private isListening = false;
  private stopResolver: ((res: TranscriptionResult) => void) | null = null;
  private stopRejector: ((err: Error) => void) | null = null;

  public isSupported(): boolean {
    if (typeof window === 'undefined') return false;
    return Boolean((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  }

  public async startListening(languageHint = 'en-IN'): Promise<void> {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      throw new Error(
        'Live speech recognition is unavailable in this environment; please type your message instead.'
      );
    }

    // Request mic permission cleanly via getUserMedia first if available
    if (navigator.mediaDevices?.getUserMedia) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
    }

    this.transcriptParts = [];
    this.isListening = true;
    const rec = new SpeechRec();
    rec.lang = languageHint;
    rec.continuous = true;
    rec.interimResults = false;

    rec.onresult = (event: any) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          const text = String(event.results[i][0]?.transcript || '').trim();
          if (text) this.transcriptParts.push(text);
        }
      }
    };

    rec.onerror = (event: any) => {
      if (event.error === 'not-allowed') {
        this.isListening = false;
        this.stopRejector?.(
          new Error('Microphone permission was denied. Please allow microphone access in Windows Settings.')
        );
        this.stopResolver = null;
        this.stopRejector = null;
      }
    };

    rec.onend = () => {
      this.isListening = false;
      const text = this.transcriptParts.join(' ').trim();
      this.stopResolver?.({ text, language: languageHint });
      this.stopResolver = null;
      this.stopRejector = null;
    };

    this.recognition = rec;
    rec.start();
  }

  public stopListening(): Promise<TranscriptionResult> {
    return new Promise((resolve, reject) => {
      if (!this.recognition || !this.isListening) {
        resolve({ text: this.transcriptParts.join(' ').trim() });
        return;
      }
      this.stopResolver = resolve;
      this.stopRejector = reject;
      try {
        this.recognition.stop();
      } catch (err: any) {
        this.isListening = false;
        resolve({ text: this.transcriptParts.join(' ').trim() });
      }
    });
  }

  public cancel(): void {
    this.isListening = false;
    try {
      this.recognition?.abort();
    } catch {}
    this.recognition = null;
    this.transcriptParts = [];
    this.stopResolver = null;
    this.stopRejector = null;
  }
}

export class AudioRecordingService {
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];
  private stream: MediaStream | null = null;

  async startRecording(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone access is not supported by your browser or environment.');
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      this.audioChunks = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/wav';

      this.mediaRecorder = new MediaRecorder(this.stream, { mimeType });

      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          this.audioChunks.push(event.data);
        }
      };

      this.mediaRecorder.start(250);
    } catch (err: any) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        throw new Error('Microphone permission was denied. Please allow microphone access in your Windows / system settings.');
      }
      throw new Error(`Failed to access microphone: ${err.message || 'Unknown error'}`);
    }
  }

  stopRecording(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder) {
        reject(new Error('No active recording found.'));
        return;
      }

      this.mediaRecorder.onstop = () => {
        const mimeType = this.mediaRecorder?.mimeType || 'audio/webm';
        const audioBlob = new Blob(this.audioChunks, { type: mimeType });

        if (this.stream) {
          this.stream.getTracks().forEach((track) => track.stop());
          this.stream = null;
        }
        this.mediaRecorder = null;
        this.audioChunks = [];

        resolve(audioBlob);
      };

      this.mediaRecorder.onerror = (e) => reject(e);

      if (this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      }
    });
  }

  cancelRecording(): void {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {}
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
    this.audioChunks = [];
  }
}

export async function transcribeAudioWithGroq(): Promise<TranscriptionResult> {
  throw new Error(
    'Groq Whisper transcription was removed; voice input uses local SpeechRecognition when supported.'
  );
}
