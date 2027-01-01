import { useState, type CSSProperties } from 'react';
import { MoaMascot } from './MoaMascot';

export const moaScenes = [
  'drink',
  'juggle',
  'care',
  'sleep',
  'yawn',
  'pushups',
  'roll',
  'jump',
  'run',
  'wink',
  'love',
  'angry',
  'mother',
  'surf',
  'wave',
  'curious',
  'stroll',
  'happy',
] as const;
type Scene = (typeof moaScenes)[number];
const playback: Record<Scene, [seconds: number, cycles: number, still: number]> = {
  drink: [4, 1, 2],
  juggle: [3.6, 1, 2],
  care: [4.8, 1, 2],
  sleep: [6, 1, 5],
  yawn: [4, 1, 3],
  pushups: [1.2, 3, 2],
  roll: [3.6, 1, 3],
  jump: [3, 1, 2],
  run: [0.75, 4, 3],
  wink: [3, 1, 2],
  love: [4.5, 1, 3],
  angry: [4.8, 1, 2],
  mother: [5.4, 1, 3],
  surf: [3.6, 1, 2],
  wave: [3, 1, 3],
  curious: [3.6, 1, 3],
  stroll: [1.2, 3, 2],
  happy: [3, 1, 3],
};

/** Six illustrated key poses. Fetch only the chosen scene; no animation timers. */
export const MoaSequence = ({
  scene,
  onComplete,
  onFail,
  holdStill = false,
  loop = false,
  initiallyReady = false,
}: {
  scene: Scene;
  onComplete: () => void;
  /** Called instead of `onComplete` when the scene cannot be shown. */
  onFail?: () => void;
  /** After playing once, stay on the scene's own resting pose. */
  holdStill?: boolean;
  /** Keep replaying the scene continuously until hidden or switched. */
  loop?: boolean;
  initiallyReady?: boolean;
}) => {
  const [ready, setReady] = useState(initiallyReady);
  const [rested, setRested] = useState(false);
  const [seconds, cycles, still] = playback[scene];
  return (
    <span
      className="moa-sequence"
      data-moa-scene={scene}
      style={
        {
          '--scene-time': `${seconds}s`,
          '--scene-cycles': loop ? 'infinite' : cycles,
          '--scene-still': `${(-100 * still) / 6}%`,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {!ready && (
        <span className="moa-sequence-placeholder">
          <MoaMascot className="size-full" />
        </span>
      )}
      <img
        src={`/images/moa/moa-${scene}-v2.webp`}
        alt=""
        width={1728}
        height={168}
        decoding="async"
        draggable={false}
        className="moa-scene-frames"
        data-ready={ready}
        data-loop={loop ? 'true' : undefined}
        data-rested={rested}
        onLoad={() => setReady(true)}
        onError={onFail ?? onComplete}
        onAnimationEnd={event => {
          event.stopPropagation();
          if (loop) return;
          if (holdStill) setRested(true);
          onComplete();
        }}
      />
    </span>
  );
};
