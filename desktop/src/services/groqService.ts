/**
 * Legacy compatibility shim: direct browser Groq calls have been removed.
 * All AI requests now route through the authenticated FastAPI backend Custom AI service.
 */
import { detectLanguage } from './languageService';

export { detectLanguage };

export const GROQ_MODELS: Array<{ id: string; name: string }> = [
  { id: 'gemma3:1b', name: 'VDart Custom Gemma 3 (Backend-Managed)' },
];

export interface GroqChatOptions {
  apiKey?: string;
  model?: string;
  systemPrompt: string;
  messages: Array<{ role: string; content: string }>;
  temperature?: number;
  maxTokens?: number;
}

export async function sendGroqChatMessage(_options: GroqChatOptions): Promise<{
  content: string;
  language: 'ta' | 'en' | 'tanglish';
}> {
  throw new Error(
    'Direct frontend Groq calls are disabled. Route AI requests through the VCamp backend API.'
  );
}
