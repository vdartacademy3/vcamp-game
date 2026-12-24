import React, { useState, useCallback, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import * as THREE from 'three';
import { CompanionModel } from './CompanionModel';
import { GlbCharacterModel } from './GlbCharacterModel';
import { StudioLighting, GroundedContactShadow } from './StudioLighting';
import { useCompanionStore } from '../stores/companionStore';
import { useDesktopStore } from '../stores/desktopStore';
import { desktopMovementService } from '../services/desktopMovementService';

interface CompanionSceneProps {
  onRobotClick?: () => void;
  onRobotDoubleClick?: () => void;
  forceActive?: boolean;
}

export const CompanionScene: React.FC<CompanionSceneProps> = ({
  onRobotClick,
  onRobotDoubleClick,
  forceActive = false,
}) => {
  const {
    state,
    setState,
    isChatOpen,
    setIsChatOpen,
    isSleeping,
    setIsSleeping,
    triggerAction,
    selectedCharacterId,
    characterLoadStatus,
    isDashboardOpen,
  } = useCompanionStore();
  const isCompanionVisible = useDesktopStore((s) => s.isCompanionVisible);
  const interactionBehavior = useDesktopStore((s) => s.settings.interactionBehavior);
  const [pointer, setPointer] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; time: number } | null>(null);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    desktopMovementService.stopMovement();

    dragRef.current = {
      startX: e.screenX,
      startY: e.screenY,
      time: Date.now(),
    };
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    setPointer({ x, y });

    if (dragRef.current && e.buttons === 1) {
      const dist = Math.hypot(e.screenX - dragRef.current.startX, e.screenY - dragRef.current.startY);
      if (dist > 4) {
        desktopMovementService.startDrag();
        dragRef.current = null;
      }
    }
  }, []);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      void desktopMovementService.endDrag();
      if (dragRef.current) {
        const dt = Date.now() - dragRef.current.time;
        const dist = Math.hypot(e.screenX - dragRef.current.startX, e.screenY - dragRef.current.startY);
        dragRef.current = null;

        if (dist < 6 && dt < 350) {
          if (onRobotClick) {
            onRobotClick();
          } else if (isSleeping) {
            setIsSleeping(false);
            triggerAction('greet', 2000);
          } else if (interactionBehavior === 'wave') {
            triggerAction('greet', 2500);
          } else {
            setIsChatOpen(!isChatOpen);
          }
        }
      }
    },
    [onRobotClick, isSleeping, setIsSleeping, triggerAction, interactionBehavior, isChatOpen, setIsChatOpen]
  );

  const handlePointerEnter = useCallback(() => {
    if (state === 'idle') {
      setState('hover');
    }
  }, [state, setState]);

  const handlePointerLeave = useCallback(() => {
    void desktopMovementService.endDrag();
    if (state === 'hover') {
      setState('idle');
    }
    dragRef.current = null;
  }, [state, setState]);

  const isGlbCharacter = selectedCharacterId !== 'vcamp_robot';
  // Suspend the background overlay WebGL scene while the Dashboard / Avatar Studio modal is open
  // so only a single 3D Canvas compiles shaders and renders at a time.
  const isSuspendedByModal = isDashboardOpen && !forceActive;
  const shouldRenderCanvas = !isSuspendedByModal && (isCompanionVisible || forceActive);

  return (
    <div
      className="relative w-full h-full cursor-grab active:cursor-grabbing select-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onRobotDoubleClick?.();
      }}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      title="Click to interact • Double-click for Actions • Drag anywhere on desktop"
    >
      {isGlbCharacter && characterLoadStatus === 'loading' && !isSuspendedByModal && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
          <div className="px-2.5 py-1 rounded-full bg-white/95 border border-vcamp-border text-[10px] font-semibold text-vcamp-primary shadow-sm animate-pulse">
            Loading 3D Character...
          </div>
        </div>
      )}

      <Canvas
        frameloop={shouldRenderCanvas ? 'always' : 'never'}
        shadows="soft"
        dpr={[1, 1.5]}
        camera={{ position: [0, 0.05, 4.0], fov: 40, near: 0.1, far: 50 }}
        gl={{
          alpha: true,
          antialias: true,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: false,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.0,
        }}
        onCreated={({ gl }) => {
          // Avoid synchronous pre-uniform validateProgram() stalls/false-positives in ANGLE D3D11 on morphed SkinnedMeshes
          gl.debug.checkShaderErrors = false;
        }}
        style={{ background: 'transparent' }}
      >
        <StudioLighting environmentIntensity={isGlbCharacter ? 0.48 : 0.4} lightTheme />

        {!isSuspendedByModal &&
          (isGlbCharacter ? (
            <>
              <GlbCharacterModel key={selectedCharacterId} characterId={selectedCharacterId} enableDesktopTransform />
              <GroundedContactShadow y={-1.1} radius={0.68} />
            </>
          ) : (
            <CompanionModel pointerPosition={pointer} />
          ))}
      </Canvas>
    </div>
  );
};
