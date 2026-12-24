import { questionBankService, QuestionItem, MOOD_TO_CATEGORIES } from './questionBankService';
import { userProfileService } from './userProfileService';
import { useCompanionStore, SentimentType, RobotEmotion } from '../stores/companionStore';
import { analyzeSentimentLocal } from './sentimentService';
import { speechService } from './speechService';
import { moodTimelineService } from './moodTimelineService';
import { apiClient } from './apiClient';
import { useAuthStore } from '../stores/authStore';

export interface QuestionEngineConfig {
  intervalSeconds: number;       // e.g. 120 (Testing: 2 minutes)
  isAutoEnabled: boolean;         // Master toggle for automatic periodic questions
  isPaused: boolean;              // Pause / Resume toggle
  dailyLimit: number;             // Maximum questions per day (relaxed for testing)
  quietHoursEnabled: boolean;     // Enable quiet hours
  quietHoursStart: string;        // "22:00"
  quietHoursEnd: string;          // "08:00"
  isTestingMode: boolean;         // True: 2-minute testing mode active
}

const CONFIG_KEY = 'vcamp_question_engine_config_v2';
const DAILY_TRACK_KEY = 'vcamp_daily_question_count_v2';

class QuestionEngineService {
  private currentQuestion: QuestionItem | null = null;
  private currentBackendMeta: {
    category_id?: number;
    question_reference_id?: number;
    generated_question_id?: number;
    question_key: string;
    trigger_context: string;
    generation_source?: string;
    model_provider?: string;
    model_name?: string;
  } | null = null;
  private assistantFollowUp: string | null = null;
  private isThinking: boolean = false;
  private config: QuestionEngineConfig = {
    intervalSeconds: 120, // Default 120 seconds (2 minutes for testing)
    isAutoEnabled: true,
    isPaused: false,
    dailyLimit: 80,
    quietHoursEnabled: false, // Disabled by default in testing mode so questions fire immediately
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    isTestingMode: true,
  };
  private lastAskedTimestamp: number = Date.now();
  private timerId: NodeJS.Timeout | null = null;
  private listeners: ((state: {
    question: QuestionItem | null;
    followUp: string | null;
    isThinking: boolean;
    isPaused: boolean;
    isAutoEnabled: boolean;
    intervalSeconds: number;
    secondsUntilNext: number;
  }) => void)[] = [];

  constructor() {
    this.loadConfig();
    this.lastAskedTimestamp = Date.now();
    this.startScheduler();
  }

  private loadConfig() {
    try {
      const stored = localStorage.getItem(CONFIG_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        this.config = { ...this.config, ...parsed };
      }
    } catch {}
  }

  public saveConfig(updates: Partial<QuestionEngineConfig>) {
    this.config = { ...this.config, ...updates };
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(this.config));
    } catch {}
    this.notify();
  }

  public getConfig(): QuestionEngineConfig {
    return { ...this.config };
  }

  public getSecondsUntilNext(): number {
    if (!this.config.isAutoEnabled || this.config.isPaused) return -1;
    const elapsed = Math.floor((Date.now() - this.lastAskedTimestamp) / 1000);
    return Math.max(0, this.config.intervalSeconds - elapsed);
  }

  public subscribe(cb: (state: {
    question: QuestionItem | null;
    followUp: string | null;
    isThinking: boolean;
    isPaused: boolean;
    isAutoEnabled: boolean;
    intervalSeconds: number;
    secondsUntilNext: number;
  }) => void): () => void {
    this.listeners.push(cb);
    cb({
      question: this.currentQuestion,
      followUp: this.assistantFollowUp,
      isThinking: this.isThinking,
      isPaused: this.config.isPaused,
      isAutoEnabled: this.config.isAutoEnabled,
      intervalSeconds: this.config.intervalSeconds,
      secondsUntilNext: this.getSecondsUntilNext(),
    });
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  private notify() {
    const s = {
      question: this.currentQuestion,
      followUp: this.assistantFollowUp,
      isThinking: this.isThinking,
      isPaused: this.config.isPaused,
      isAutoEnabled: this.config.isAutoEnabled,
      intervalSeconds: this.config.intervalSeconds,
      secondsUntilNext: this.getSecondsUntilNext(),
    };
    this.listeners.forEach((cb) => cb(s));
  }

  public getActiveQuestion(): QuestionItem | null {
    return this.currentQuestion;
  }

  public getFollowUp(): string | null {
    return this.assistantFollowUp;
  }

  public isBusyThinking(): boolean {
    return this.isThinking;
  }

  private isQuietHours(): boolean {
    if (!this.config.quietHoursEnabled) return false;
    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    const [startH, startM] = this.config.quietHoursStart.split(':').map((v) => parseInt(v, 10));
    const [endH, endM] = this.config.quietHoursEnd.split(':').map((v) => parseInt(v, 10));

    const startTotal = startH * 60 + startM;
    const endTotal = endH * 60 + endM;

    if (startTotal <= endTotal) {
      return currentMins >= startTotal && currentMins < endTotal;
    } else {
      return currentMins >= startTotal || currentMins < endTotal;
    }
  }

  private getTodayQuestionCount(): number {
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      const raw = localStorage.getItem(DAILY_TRACK_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.date === todayStr) {
          return parsed.count || 0;
        }
      }
    } catch {}
    return 0;
  }

  private incrementDailyCount() {
    try {
      const todayStr = new Date().toISOString().split('T')[0];
      const count = this.getTodayQuestionCount() + 1;
      localStorage.setItem(DAILY_TRACK_KEY, JSON.stringify({ date: todayStr, count }));
    } catch {}
  }

  /**
   * Intelligently selects a validated, unasked question matching user mood and context.
   */
  public selectBestQuestion(): QuestionItem | null {
    const activeProfile = userProfileService.getActiveProfile();
    const askedIds = new Set(activeProfile.questionHistory.map((h) => h.questionId));
    const currentMood = useCompanionStore.getState().sentiment || 'neutral';

    const preferredCats = MOOD_TO_CATEGORIES[currentMood] || [];
    const allValidated = questionBankService.getAllQuestions().filter((q) => q.isActive && !askedIds.has(q.id));

    if (allValidated.length === 0) {
      // If user has answered all questions, fallback to any active question
      const fallback = questionBankService.getAllQuestions().filter((q) => q.isActive);
      return fallback[Math.floor(Math.random() * fallback.length)] || null;
    }

    // Try finding questions in preferred categories for mood
    const moodMatched = allValidated.filter((q) => preferredCats.includes(q.category));
    if (moodMatched.length > 0) {
      return moodMatched[Math.floor(Math.random() * moodMatched.length)];
    }

    // Otherwise random from unasked validated questions
    return allValidated[Math.floor(Math.random() * allValidated.length)];
  }

  private rephraseReferenceIndirectly(rawText: string, category: string): string {
    const cleanCat = (category || 'workday').toLowerCase();
    const cleaned = (rawText || '').trim();
    if (!cleaned) {
      return `How have things been feeling around ${cleanCat} for you lately?`;
    }
    const normalized = cleaned.replace(/^are you\s+/i, 'have you noticed feeling ')
      .replace(/^how would you describe\s+/i, 'how has ')
      .replace(/\byour current\b/gi, 'your day-to-day');
    if (normalized.toLowerCase() === cleaned.toLowerCase()) {
      return `Checking in softly on ${cleanCat} — how has everything been pacing for you today?`;
    }
    return normalized.endsWith('?') ? `Quick check-in — ${normalized.charAt(0).toLowerCase()}${normalized.slice(1)}` : `Checking in softly — how has ${cleanCat} been feeling for you lately?`;
  }

  private async recordBackendInteraction(
    status: 'answered' | 'skipped' | 'snoozed' | 'dismissed',
    answerText?: string
  ): Promise<{ followup_reply?: string } | null> {
    const meta = this.currentBackendMeta;
    const q = this.currentQuestion;
    const { authMode } = useAuthStore.getState();
    if (authMode !== 'enterprise' || !apiClient.getToken() || !q) return null;

    try {
      return await apiClient.post('/questions/respond', {
        question_key: meta?.question_key || `local_q_${q.id}`,
        question_text: q.text,
        trigger_context: meta?.trigger_context || q.category.toLowerCase().replace(/\s+/g, '_'),
        category_id: meta?.category_id,
        question_reference_id: meta?.question_reference_id,
        generated_question_id: meta?.generated_question_id,
        generation_source: meta?.generation_source || 'ai',
        model_provider: meta?.model_provider,
        model_name: meta?.model_name,
        status,
        answer_text: answerText,
      });
    } catch {
      return null;
    }
  }

  public presentBackendSuggestion(suggestion: {
    question_key: string;
    question_text: string;
    generated_question?: string;
    generated_question_id?: number;
    category_id?: number;
    category_name?: string;
    question_reference_id?: number;
    trigger_context?: string;
    generation_source?: string;
    model_provider?: string;
    model_name?: string;
    options?: string[];
  }): boolean {
    if (!suggestion || !(suggestion.generated_question || suggestion.question_text)) {
      return false;
    }
    if (this.currentQuestion !== null || this.isThinking) {
      return false;
    }
    const configActive = this.config.isAutoEnabled && !this.config.isPaused && !this.isQuietHours();
    if (!configActive) return false;

    const optionDict: Record<string, string> = {};
    (suggestion.options || ['Helpful check-in', 'Doing fine', 'Skip for now']).forEach((opt, idx) => {
      optionDict[String.fromCharCode(65 + idx)] = opt;
    });

    const displayText = suggestion.generated_question || suggestion.question_text;
    const refId = suggestion.question_reference_id || Date.now();
    this.currentQuestion = {
      id: refId,
      text: displayText,
      category: suggestion.category_name || suggestion.trigger_context || 'General Wellbeing',
      options: optionDict,
      qualityScore: 1,
      status: 'validated',
      flags: [],
      isActive: true,
    };
    this.currentBackendMeta = {
      category_id: suggestion.category_id,
      question_reference_id: suggestion.question_reference_id,
      generated_question_id: suggestion.generated_question_id,
      question_key: suggestion.question_key,
      trigger_context: suggestion.trigger_context || 'general',
      generation_source: suggestion.generation_source || 'ai',
      model_provider: suggestion.model_provider,
      model_name: suggestion.model_name,
    };
    this.assistantFollowUp = null;
    this.isThinking = false;
    this.lastAskedTimestamp = Date.now();
    this.incrementDailyCount();

    const store = useCompanionStore.getState();
    if (store.isSleeping) store.setIsSleeping(false);
    store.setEmotion('curious', 3500);
    store.triggerAction('greet', 2500);

    if (store.autoSpeak && !this.isQuietHours()) {
      speechService.speak(displayText, {
        rate: store.speechRate,
        pitch: store.speechPitch,
        voiceName: store.speechVoice,
      });
    }

    this.notify();
    return true;
  }

  /**
   * Triggers a question check-in directly beside the desktop robot.
   */
  public triggerQuestion(force: boolean = false): boolean {
    if (!force) {
      // Prevent overlapping question popups if one is already open or thinking
      if (this.currentQuestion !== null || this.isThinking) {
        return false;
      }

      if (!this.config.isAutoEnabled) return false;
      if (this.config.isPaused) return false;
      if (this.isQuietHours()) return false;
      if (this.getTodayQuestionCount() >= this.config.dailyLimit) return false;

      // Check if user is currently chatting or speaking
      const companionState = useCompanionStore.getState();
      if (companionState.isChatOpen || companionState.isRecording || companionState.isSpeaking) {
        // Postpone next trigger by 30 seconds
        this.lastAskedTimestamp = Date.now() - (this.config.intervalSeconds * 1000) + 30000;
        return false;
      }
    }

    const { authMode } = useAuthStore.getState();
    if (authMode === 'enterprise' && apiClient.getToken()) {
      void apiClient.get('/questions/next')
        .then((res) => {
          if (res?.consent_enabled && !res?.quiet_hours_active && res?.suggestion) {
            this.presentBackendSuggestion(res.suggestion);
          } else if (force && res?.consent_enabled !== false) {
            this.triggerLocalIndirectFallback();
          }
        })
        .catch(() => {
          if (force) this.triggerLocalIndirectFallback();
        });
      return true;
    }

    return this.triggerLocalIndirectFallback();
  }

  private triggerLocalIndirectFallback(): boolean {
    if (!questionBankService.isLoaded()) {
      void questionBankService.ensureLoaded().then(() => {
        if (questionBankService.getAllQuestions().length > 0 && this.currentQuestion === null) {
          this.triggerLocalIndirectFallback();
        }
      });
      return false;
    }
    const q = this.selectBestQuestion();
    if (!q) return false;

    const indirectText = this.rephraseReferenceIndirectly(q.text, q.category);
    this.currentQuestion = { ...q, text: indirectText };
    this.currentBackendMeta = null;
    this.assistantFollowUp = null;
    this.isThinking = false;
    this.lastAskedTimestamp = Date.now();
    this.incrementDailyCount();

    // 1. Robot attention / greeting animation before asking
    const store = useCompanionStore.getState();
    if (store.isSleeping) {
      store.setIsSleeping(false);
    }
    store.setEmotion('curious', 3500);
    store.triggerAction('greet', 2500);

    // 2. Announce question via TTS if enabled and not forced silent
    if (store.autoSpeak && !this.isQuietHours()) {
      speechService.speak(indirectText, {
        rate: store.speechRate,
        pitch: store.speechPitch,
        voiceName: store.speechVoice,
      });
    }

    this.notify();
    return true;
  }

  /**
   * Submits the user's answer (option selection or freeform text).
   * Generates a dynamic Groq response and saves everything in backend storage silently.
   */
  public async submitAnswer(answerText: string, optionKey?: string) {
    if (!this.currentQuestion) return;

    const qId = this.currentQuestion.id;
    const qCategory = this.currentQuestion.category;
    const qText = this.currentQuestion.text;

    this.isThinking = true;
    useCompanionStore.getState().setEmotion('thinking');
    this.notify();

    // 1. Silently record question answer in UserProfile backend + Enterprise AI context
    userProfileService.recordQuestionAction(qId, 'answered', optionKey, answerText);
    const backendRespondPromise = this.recordBackendInteraction('answered', answerText);

    // 2. Analyze sentiment of user response
    const sentimentRes = analyzeSentimentLocal(answerText);
    moodTimelineService.recordMood(sentimentRes.sentiment, sentimentRes.confidence, `Question Check-in: ${answerText}`);
    useCompanionStore.getState().setSentiment(sentimentRes.sentiment, sentimentRes.confidence);

    // 3. Procedural robot reaction to user answer
    const store = useCompanionStore.getState();
    const emotionMap: Record<SentimentType, RobotEmotion> = {
      happy: 'happy',
      excited: 'excited',
      motivated: 'proud',
      stressed: 'empathetic',
      confused: 'curious',
      tired: 'gentle',
      sad: 'empathetic',
      frustrated: 'calm',
      angry: 'calm',
      neutral: 'attentive',
      anxious: 'concerned',
      calm: 'calm',
      disappointed: 'gentle',
      curious: 'curious',
      mixed: 'attentive',
      ambiguous: 'attentive',
      insufficient_evidence: 'neutral',
    };
    store.setEmotion(emotionMap[sentimentRes.sentiment] || 'attentive', 4000);

    if (sentimentRes.sentiment === 'happy' || sentimentRes.sentiment === 'excited') {
      store.triggerAction('play', 3500);
    } else if (sentimentRes.sentiment === 'motivated') {
      store.triggerAction('greet', 2500);
    } else if (sentimentRes.sentiment === 'tired' || sentimentRes.sentiment === 'sad') {
      store.triggerAction('listen', 3000);
    } else {
      store.triggerAction('speak', 3000);
    }

    // 4. Use server-generated Custom AI follow-up reply, or empathetic contextual fallback offline
    try {
      const backendFollowup = await backendRespondPromise;
      const reply =
        backendFollowup?.followup_reply ||
        `Thank you for sharing! I've noted that for your daily pacing. Take care!`;

      this.assistantFollowUp = reply;
      this.isThinking = false;
      this.notify();

      // Speak follow-up aloud if auto-speak is enabled
      if (store.autoSpeak && !this.isQuietHours()) {
        speechService.speak(reply, {
          rate: store.speechRate,
          pitch: store.speechPitch,
          voiceName: store.speechVoice,
        });
      }

      // Automatically dismiss speech bubble after 7 seconds
      setTimeout(() => {
        this.dismiss();
      }, 7000);
    } catch (err) {
      console.error('[QuestionEngine] Follow-up error:', err);
      this.assistantFollowUp = `Thank you for sharing your thoughts! I'm here to support your workday.`;
      this.isThinking = false;
      this.notify();
      setTimeout(() => this.dismiss(), 5000);
    }
  }

  public skip() {
    if (this.currentQuestion) {
      userProfileService.recordQuestionAction(this.currentQuestion.id, 'skipped');
      this.recordBackendInteraction('skipped');
    }
    this.dismiss();
  }

  public snooze(minutes: number = 2) {
    if (this.currentQuestion) {
      userProfileService.recordQuestionAction(this.currentQuestion.id, 'postponed');
      this.recordBackendInteraction('snoozed');
    }
    this.dismiss();
    // Postpone next trigger by specified minutes (default 2m during testing)
    this.lastAskedTimestamp = Date.now() - (this.config.intervalSeconds * 1000) + (minutes * 60 * 1000);
    this.notify();
  }

  public dismiss() {
    if (this.currentQuestion && !this.assistantFollowUp) {
      this.recordBackendInteraction('dismissed');
    }
    this.currentQuestion = null;
    this.currentBackendMeta = null;
    this.assistantFollowUp = null;
    this.isThinking = false;
    useCompanionStore.getState().setEmotion('neutral');
    this.notify();
  }

  public togglePause(): boolean {
    this.config.isPaused = !this.config.isPaused;
    this.saveConfig({ isPaused: this.config.isPaused });
    return this.config.isPaused;
  }

  public toggleAutoEnabled(): boolean {
    this.config.isAutoEnabled = !this.config.isAutoEnabled;
    this.saveConfig({ isAutoEnabled: this.config.isAutoEnabled });
    return this.config.isAutoEnabled;
  }

  public setIntervalSeconds(seconds: number) {
    this.saveConfig({ intervalSeconds: seconds });
  }

  private startScheduler() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }

    // Single master background scheduler loop checking every 2 seconds
    this.timerId = setInterval(() => {
      if (!this.config.isAutoEnabled || this.config.isPaused) return;

      // Do not overlap if a question popup or follow-up is already active
      if (this.currentQuestion !== null || this.isThinking || this.assistantFollowUp !== null) {
        return;
      }

      // Check elapsed time against intervalSeconds (120 seconds default for testing)
      const elapsedSeconds = (Date.now() - this.lastAskedTimestamp) / 1000;
      if (elapsedSeconds >= this.config.intervalSeconds) {
        this.triggerQuestion(false);
      }
    }, 2000);
  }
}

export const questionEngineService = new QuestionEngineService();
