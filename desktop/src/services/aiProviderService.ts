import { ChatMessage } from '../stores/conversationStore';
import { detectLanguage } from './languageService';

export type AIProviderId = 'custom' | 'offline';

export interface AIConfig {
  provider: AIProviderId;
  model: string;
}

export const AI_PROVIDERS: Array<{
  id: AIProviderId;
  name: string;
  models: Array<{ id: string; label: string }>;
}> = [
  {
    id: 'custom',
    name: 'VDart Custom Gemma AI (Backend-Managed)',
    models: [{ id: 'gemma3:1b', label: 'VDart Gemma 3 1B (Hosted)' }],
  },
  {
    id: 'offline',
    name: 'Offline Local Assistant',
    models: [{ id: 'vcamp-local-empathetic', label: 'VCamp Local Context Engine' }],
  },
];

const PROVIDER_KEY = 'vcamp_ai_provider';

export function getSavedAIProvider(): AIProviderId {
  try {
    const val = localStorage.getItem(PROVIDER_KEY);
    if (val === 'offline') return 'offline';
  } catch {}
  return 'custom';
}

export function saveAIProvider(provider: AIProviderId): void {
  try {
    localStorage.setItem(PROVIDER_KEY, provider === 'offline' ? 'offline' : 'custom');
  } catch {}
}

export function buildOfflineContextualReply(
  userText: string,
  lang: 'ta' | 'en' | 'tanglish',
  sentiment: string,
  companionNickname: string = 'VCamp'
): string {
  const nick = companionNickname.trim() || 'VCamp';
  const lower = userText.toLowerCase();
  if (/\b(dance|groove|boogie|party|celebrate)\b/i.test(lower)) {
    return 'Putting on my groove moves right now! Watch this dance sequence.';
  }
  if (/\b(laugh hard|hard laugh|hilarious|crack up|rofl|lmao)\b/i.test(lower)) {
    return 'Hahaha, that really cracked me up!';
  }
  if (/\b(laugh|joke|funny|haha|lol)\b/i.test(lower)) {
    return 'Haha, glad to share a good laugh with you!';
  }
  if (/\b(jump|leap|hop)\b/i.test(lower)) {
    return 'Here goes an energetic running jump!';
  }
  if (/\b(walk|stroll)\b/i.test(lower)) {
    return 'Taking a steady walk right here in the workspace.';
  }
  if (/\b(run|sprint|jog)\b/i.test(lower)) {
    return 'Picking up the pace with a full run!';
  }
  if (/\b(punch|push|knock\s*down|knockdown)\b/i.test(lower)) {
    return 'Executing that action sequence right now—and recovering smoothly back to Ready pose!';
  }
  if (/\b(hi|hello|hey|wave|vanakkam|வணக்கம்)\b/i.test(lower)) {
    if (lang === 'ta') return `வணக்கம்! நான் ${nick}. இன்று உங்கள் பணிகளில் நான் எப்படி உதவ முடியும்?`;
    if (lang === 'tanglish') return `Vanakkam! Naan ${nick}. Innaiku ungalukku epdi help panna mudiyum?`;
    return `Hello! I'm ${nick} — waving hi! How can I assist you with your tasks today?`;
  }
  if (sentiment === 'stressed' || sentiment === 'tired' || /\b(workload|deadline|busy|pressure)\b/i.test(lower)) {
    if (lang === 'ta') return 'பணிச்சுமை அதிகமாக இருந்தால், முதலில் முக்கியமான பணிகளை வரிசைப்படுத்தலாம். சிறிய இடைவெளி எடுத்துக்கொள்ளுங்கள்.';
    if (lang === 'tanglish') return 'Work pressure adhigama irundha oru chinna break edunga. Top priorities-a list panni focus pannalam.';
    return 'It sounds like your workload is heavy right now. Would you like to prioritize your next 1-2 tasks together?';
  }
  if (sentiment === 'frustrated' || sentiment === 'angry' || sentiment === 'confused') {
    return 'I am listening carefully. Share the specific blocker or question, and we can work through it step by step.';
  }
  if (sentiment === 'happy' || sentiment === 'excited' || sentiment === 'motivated') {
    return 'Glad to hear things are going well! Let me know what you would like to tackle next.';
  }
  return 'I am currently using local offline assistance. Connect to your VCamp session for full Custom AI responses.';
}

/**
 * Local offline fallback only — authenticated sessions always call backend `/conversations/chat`.
 * Never makes direct calls from frontend JavaScript to external AI servers.
 */
export async function generateCompanionReply(options: {
  provider: AIProviderId;
  model: string;
  systemPrompt?: string;
  companionNickname?: string;
  messages: ChatMessage[];
  detectedSentiment: string;
}): Promise<{ content: string; language: 'ta' | 'en' | 'tanglish'; providerUsed: string }> {
  const lastMsg = options.messages[options.messages.length - 1]?.content || '';
  const detectedLang = detectLanguage(lastMsg);
  const nick = (options.companionNickname || 'VCamp').trim() || 'VCamp';

  return {
    content: buildOfflineContextualReply(lastMsg, detectedLang, options.detectedSentiment, nick),
    language: detectedLang,
    providerUsed: 'offline_contextual',
  };
}
