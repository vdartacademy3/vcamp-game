import React, { useEffect, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { CANONICAL_STATE_META_MAP } from '../characters/animationMapping';
import { getCharacterById } from '../characters/characterRegistry';
import {
  instantiateCharacterScene,
  loadCharacterBundle,
  LoadedCharacterBundle,
} from '../characters/glbAssetLoader';
import { CanonicalAnimationState } from '../characters/types';
import {
  animationController,
  AnimationControllerState,
} from '../services/animationController';
import { desktopMovementService } from '../services/desktopMovementService';
import { useCompanionStore } from '../stores/companionStore';
import { useDesktopStore } from '../stores/desktopStore';

interface GlbCharacterModelProps {
  characterId: string;
  /** True in the floating desktop companion viewport; false in Character Studio preview. */
  enableDesktopTransform?: boolean;
  /** Optional local animation speed override (falls back to store/controller). */
  speedOverride?: number;
  /** Optional local scale multiplier override. */
  scaleOverride?: number;
  /** Optional local Y-rotation in degrees override. */
  rotationYDegOverride?: number;
  /** Callback when bundle finishes loading or errors. */
  onBundleLoaded?: (bundle: LoadedCharacterBundle) => void;
  onLoadError?: (error: Error) => void;
}

export const GlbCharacterModel: React.FC<GlbCharacterModelProps> = ({
  characterId,
  enableDesktopTransform = false,
  speedOverride,
  scaleOverride,
  rotationYDegOverride,
  onBundleLoaded,
  onLoadError,
}) => {
  const characterDef = getCharacterById(characterId);
  const storeSettings = useCompanionStore((s) => s.characterSettings[characterId]);
  const robotZ = useCompanionStore((s) => s.robotZ);
  const movementDirection = useCompanionStore((s) => s.movementDirection);
  const setCharacterDescriptors = useCompanionStore((s) => s.setCharacterDescriptors);
  const setCharacterLoadStatus = useCompanionStore((s) => s.setCharacterLoadStatus);

  const rootGroupRef = useRef<THREE.Group>(null);
  const [sceneInstance, setSceneInstance] = useState<THREE.Group | null>(null);
  const [bundle, setBundle] = useState<LoadedCharacterBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const actionsRef = useRef<Partial<Record<CanonicalAnimationState, THREE.AnimationAction>>>({});
  const activeActionRef = useRef<{
    state: CanonicalAnimationState;
    action: THREE.AnimationAction;
  } | null>(null);
  const finishedHandlerRef = useRef<((e: { action: THREE.AnimationAction; direction: number }) => void) | null>(null);
  const completionFallbackTimerRef = useRef<number | null>(null);

  const clearFallbackTimer = () => {
    if (completionFallbackTimerRef.current !== null) {
      window.clearTimeout(completionFallbackTimerRef.current);
      completionFallbackTimerRef.current = null;
    }
  };

  // Load and cache GLB bundle, then clone an isolated skinned instance
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    if (enableDesktopTransform) {
      setCharacterLoadStatus('loading', null);
    }

    loadCharacterBundle(characterDef)
      .then((loaded) => {
        if (cancelled) return;
        const instance = instantiateCharacterScene(loaded);
        setBundle(loaded);
        setSceneInstance(instance);
        setCharacterDescriptors(loaded.descriptors);
        if (enableDesktopTransform) {
          setCharacterLoadStatus('ready', null);
        }
        onBundleLoaded?.(loaded);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : 'Failed to load character GLB';
        setLoadError(message);
        if (enableDesktopTransform) {
          setCharacterLoadStatus('error', message);
        }
        onLoadError?.(err instanceof Error ? err : new Error(message));
      });

    return () => {
      cancelled = true;
    };
  }, [characterDef.id, enableDesktopTransform]);

  // Build dedicated AnimationMixer and pre-bind all verified clips
  useEffect(() => {
    if (!sceneInstance || !bundle) return;

    const mixer = new THREE.AnimationMixer(sceneInstance);
    mixerRef.current = mixer;
    const actionMap: Partial<Record<CanonicalAnimationState, THREE.AnimationAction>> = {};

    for (const [stateKey, clip] of Object.entries(bundle.clipsByState)) {
      if (clip) {
        const action = mixer.clipAction(clip);
        actionMap[stateKey as CanonicalAnimationState] = action;
      }
    }
    actionsRef.current = actionMap;
    activeActionRef.current = null;

    const handleFinished = (event: { action: THREE.AnimationAction; direction: number }) => {
      if (finishedHandlerRef.current) {
        finishedHandlerRef.current(event);
      } else {
        const current = activeActionRef.current;
        if (current && event.action === current.action) {
          clearFallbackTimer();
          animationController.notifyClipFinished(current.state);
        }
      }
    };
    mixer.addEventListener('finished', handleFinished);

    // Play initial state immediately with zero fade-in delay
    const initialState = animationController.getState();
    applyAnimationState(initialState, 0.01);

    return () => {
      clearFallbackTimer();
      mixer.removeEventListener('finished', handleFinished);
      mixer.stopAllAction();
      mixer.uncacheRoot(sceneInstance);
      // Dispose per-instance upgraded PBR material clones (shared cached textures remain intact)
      sceneInstance.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh && mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => m?.dispose?.());
        }
      });
      mixerRef.current = null;
      actionsRef.current = {};
      activeActionRef.current = null;
    };
  }, [sceneInstance, bundle]);

  const applyAnimationState = (ctrlState: AnimationControllerState, customFade?: number) => {
    const mixer = mixerRef.current;
    if (!mixer) return;

    clearFallbackTimer();

    const targetState = ctrlState.activeState;
    let nextAction = actionsRef.current[targetState];
    if (!nextAction) {
      if (targetState === 'TALK_GESTURE') {
        nextAction = actionsRef.current.TALK || actionsRef.current.WAVE || actionsRef.current.IDLE;
      } else if (targetState === 'TALK') {
        nextAction = actionsRef.current.WAVE || actionsRef.current.IDLE;
      } else if (targetState === 'LAUGH_HARD') {
        nextAction = actionsRef.current.LAUGH || actionsRef.current.IDLE;
      } else {
        nextAction = actionsRef.current.IDLE;
      }
    }
    if (!nextAction) {
      // Character has no dedicated IDLE clip (e.g., Sheru Bhai) — stop all clips so subtle procedural breathing/sway takes over cleanly
      mixer.stopAllAction();
      activeActionRef.current = null;
      return;
    }

    const effectiveSpeed = Math.max(0.25, speedOverride ?? ctrlState.playbackSpeed ?? 1.0);
    const meta = CANONICAL_STATE_META_MAP[targetState];
    const fadeDuration = customFade ?? ctrlState.fadeDuration ?? 0.24;

    // Determine loop mode:
    // - 'loop' repeats continuously
    // - 'once' runs one finite sequence (respecting interactiveLoops / minHoldSec for >= 3-4s presence)
    // - 'auto' uses interactiveLoops for temporary actions (Dance, Wave, Walk/Run button, Laugh, Jump, Punch)
    //   unless driven continuously by desktop movement.
    let loopMode: THREE.AnimationActionLoopStyles = THREE.LoopRepeat;
    let repetitions = Infinity;
    const isDesktopMoving =
      enableDesktopTransform && desktopMovementService.getMode() !== 'idle';

    if (ctrlState.loopOverride === 'once') {
      loopMode = THREE.LoopOnce;
      repetitions = meta.interactiveLoops && meta.interactiveLoops > 1 ? meta.interactiveLoops : 1;
    } else if (ctrlState.loopOverride === 'loop') {
      loopMode = THREE.LoopRepeat;
      repetitions = Infinity;
    } else if (meta.interactiveLoops && meta.interactiveLoops > 0) {
      if ((targetState === 'WALK' || targetState === 'RUN') && isDesktopMoving) {
        loopMode = THREE.LoopRepeat;
        repetitions = Infinity;
      } else {
        loopMode = THREE.LoopRepeat;
        repetitions = meta.interactiveLoops;
      }
    } else if (meta.defaultMode === 'once') {
      loopMode = THREE.LoopOnce;
      repetitions = 1;
    }

    const actionStartTime = performance.now();
    const targetMinHoldMs =
      repetitions !== Infinity && meta.minHoldSec
        ? Math.round((meta.minHoldSec / effectiveSpeed) * 1000)
        : 0;

    const finishAfterHold = () => {
      clearFallbackTimer();
      const elapsedMs = performance.now() - actionStartTime;
      const remainMs = Math.max(0, targetMinHoldMs - elapsedMs);
      if (remainMs <= 20) {
        animationController.notifyClipFinished(targetState);
      } else {
        completionFallbackTimerRef.current = window.setTimeout(() => {
          const cur = animationController.getState();
          if (cur.activeState === targetState && cur.nonce === ctrlState.nonce) {
            animationController.notifyClipFinished(targetState);
          }
        }, remainMs);
      }
    };

    const scheduleCompletionSafety = () => {
      if (repetitions === Infinity) return;
      const clipDur = nextAction.getClip()?.duration || 1.5;
      const expectedMs = Math.max(
        targetMinHoldMs,
        Math.ceil(((clipDur * repetitions) / effectiveSpeed) * 1000)
      ) + 250;
      completionFallbackTimerRef.current = window.setTimeout(() => {
        const cur = animationController.getState();
        if (cur.activeState === targetState && cur.nonce === ctrlState.nonce) {
          animationController.notifyClipFinished(targetState);
        }
      }, expectedMs);
    };

    finishedHandlerRef.current = (event: { action: THREE.AnimationAction; direction: number }) => {
      if (event.action === nextAction) {
        finishAfterHold();
      }
    };

    const prev = activeActionRef.current;

    if (prev && prev.action === nextAction) {
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(effectiveSpeed);
      nextAction.setEffectiveWeight(1);
      nextAction.setLoop(loopMode, repetitions);
      nextAction.clampWhenFinished = repetitions !== Infinity;
      if (ctrlState.nonce > 0 && repetitions !== Infinity) {
        nextAction.reset().play();
      } else if (!nextAction.isRunning()) {
        nextAction.play();
      }
      scheduleCompletionSafety();
      return;
    }

    // Gently fade out any residual running actions instead of snapping mid-blend
    for (const act of Object.values(actionsRef.current)) {
      if (act && act !== prev?.action && act !== nextAction && act.isRunning()) {
        if (act.getEffectiveWeight() <= 0.02) {
          act.stop();
        } else {
          act.fadeOut(Math.min(fadeDuration, 0.2));
        }
      }
    }

    nextAction.enabled = true;
    nextAction.reset();
    nextAction.setEffectiveTimeScale(effectiveSpeed);
    nextAction.setEffectiveWeight(1);
    nextAction.setLoop(loopMode, repetitions);
    nextAction.clampWhenFinished = repetitions !== Infinity;
    nextAction.play();

    // Always use warp = false so mismatched clip durations (e.g. Run 0.73s -> Idle 3.2s) never distort speed
    if (prev && prev.action !== nextAction) {
      prev.action.enabled = true;
      prev.action.crossFadeTo(nextAction, fadeDuration, false);
    } else {
      nextAction.fadeIn(fadeDuration);
    }

    activeActionRef.current = { state: targetState, action: nextAction };
    scheduleCompletionSafety();
  };

  // Subscribe to centralized animationController
  useEffect(() => {
    if (!sceneInstance || !bundle) return;

    let lastNonce = -1;
    let lastSpeed = -1;

    const unsubscribe = animationController.subscribe((ctrlState) => {
      const effectiveSpeed = speedOverride ?? ctrlState.playbackSpeed;
      if (ctrlState.nonce !== lastNonce) {
        lastNonce = ctrlState.nonce;
        lastSpeed = effectiveSpeed;
        applyAnimationState(ctrlState);
      } else if (effectiveSpeed !== lastSpeed && activeActionRef.current) {
        lastSpeed = effectiveSpeed;
        activeActionRef.current.action.setEffectiveTimeScale(effectiveSpeed);
      }
    });

    return unsubscribe;
  }, [sceneInstance, bundle, speedOverride]);

  // Apply live speedOverride changes when controlled from Studio slider
  useEffect(() => {
    if (typeof speedOverride === 'number' && activeActionRef.current) {
      activeActionRef.current.action.setEffectiveTimeScale(speedOverride);
    }
  }, [speedOverride]);

  // Advance AnimationMixer and smooth transforms each frame
  useFrame(({ clock }, delta) => {
    const isPaused = enableDesktopTransform && useDesktopStore.getState().isAnimationPaused;
    if (mixerRef.current && !isPaused) {
      mixerRef.current.update(Math.min(delta, 0.05));
    }

    if (!rootGroupRef.current) return;

    const isProceduralIdleActive = !activeActionRef.current && !isPaused;
    const idleBreathScale = isProceduralIdleActive ? 1 + Math.sin(clock.elapsedTime * 2.1) * 0.008 : 1;
    const idleBreathY = isProceduralIdleActive ? Math.sin(clock.elapsedTime * 2.1) * 0.012 : 0;
    const idleBreathRotY = isProceduralIdleActive ? Math.sin(clock.elapsedTime * 1.1) * 0.04 : 0;

    const userScale = scaleOverride ?? storeSettings?.scale ?? 1.0;
    const baseScale = characterDef.defaultTransform.scale * userScale * idleBreathScale;
    const targetZ = enableDesktopTransform ? robotZ || 0 : 0;
    const depthScale = enableDesktopTransform ? Math.max(0.62, 1.0 + targetZ * 0.22) : 1.0;
    const finalScale = baseScale * depthScale;

    rootGroupRef.current.scale.set(
      THREE.MathUtils.lerp(rootGroupRef.current.scale.x, finalScale, 0.16),
      THREE.MathUtils.lerp(rootGroupRef.current.scale.y, finalScale, 0.16),
      THREE.MathUtils.lerp(rootGroupRef.current.scale.z, finalScale, 0.16)
    );

    // Keep feet planted strictly at ground floor Y regardless of scale changes
    const baseY = characterDef.defaultTransform.positionY + idleBreathY;
    rootGroupRef.current.position.y = THREE.MathUtils.lerp(rootGroupRef.current.position.y, baseY, 0.16);
    rootGroupRef.current.position.z = THREE.MathUtils.lerp(rootGroupRef.current.position.z, targetZ, 0.16);

    const userRotDeg = rotationYDegOverride ?? storeSettings?.rotationYDeg ?? 0;
    let targetRotY = THREE.MathUtils.degToRad(characterDef.defaultTransform.rotationYDeg + userRotDeg) + idleBreathRotY;

    if (enableDesktopTransform) {
      const ctrlState = animationController.getState();
      const moveMode = desktopMovementService.getMode();
      const isWindowMoving = moveMode !== 'idle';
      const isLocomotion = ctrlState.activeState === 'WALK' || ctrlState.activeState === 'RUN';
      if (isLocomotion && isWindowMoving) {
        const dir = movementDirection || desktopMovementService.getDirection();
        targetRotY += dir > 0 ? 0.55 : -0.55;
      }
    }

    rootGroupRef.current.rotation.y = THREE.MathUtils.lerp(
      rootGroupRef.current.rotation.y,
      targetRotY,
      0.16
    );
  });

  if (loadError) {
    return (
      <mesh position={[0, 0, 0]}>
        <torusGeometry args={[0.45, 0.04, 16, 32]} />
        <meshStandardMaterial color="#dc2626" />
      </mesh>
    );
  }

  if (!sceneInstance) {
    return (
      <mesh position={[0, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.42, 0.035, 16, 32]} />
        <meshStandardMaterial color="#1769d2" />
      </mesh>
    );
  }

  return (
    <group
      ref={rootGroupRef}
      position={[0, characterDef.defaultTransform.positionY, 0]}
      scale={[
        characterDef.defaultTransform.scale,
        characterDef.defaultTransform.scale,
        characterDef.defaultTransform.scale,
      ]}
    >
      <primitive object={sceneInstance} />
    </group>
  );
};
