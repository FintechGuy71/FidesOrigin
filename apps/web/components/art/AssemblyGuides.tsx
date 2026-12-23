import { useEffect, useRef, type RefObject } from 'react';

// The 120-frame Blender loop uses a cosine for axial travel. These are the
// projected offsets of the rear and front rings in the 838 × 658 camera frame.
function leads(turn: number) {
  const angle = turn * 2 * Math.PI;
  const spread = (1 - Math.cos(angle)) / 2;
  const dx = -59.72 * spread;
  const dy = 21.24 * spread;
  const entryX = 248 + dx;
  const entryY = 176 + dy;
  const rearX = 304 + dx;
  const rearY = 533 + dy;
  const frontX = 592 + 68.46 * spread;
  const frontY = 434 - 24.35 * spread;
  const wireY = 295.5 + 7.5 * Math.sin(angle);
  // Keep the last segment at 45 degrees as the pins travel.
  return {
    input: `M101 76V125H${entryX - (entryY - 125)}L${entryX} ${entryY}`,
    risk: `M183 601V569H${rearX - (569 - rearY)}L${rearX} ${rearY}`,
    riskSmall: `M161 601V573H${rearX - (573 - rearY)}L${rearX} ${rearY}`,
    policy: 'M355 601V586L435 506',
    policySmall: 'M419 601V522L435 506',
    execution: `M528 601V${frontY + (frontX - 528)}L${frontX} ${frontY}`,
    executionSmall: `M667 602L585 520V${frontY + (frontX - 585)}L${frontX} ${frontY}`,
    output: `M769 414V${wireY + 24}L745 ${wireY}`,
  };
}

const poster = leads(0);
type Lead = keyof typeof poster;
const stages: [Lead, Lead?][] = [
  ['input'],
  ['risk', 'riskSmall'],
  ['policy', 'policySmall'],
  ['execution', 'executionSmall'],
  ['output'],
];

export function AssemblyGuides({
  video,
  playing,
  paused,
}: {
  video: RefObject<HTMLVideoElement | null>;
  playing: boolean;
  paused: boolean;
}) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const film = video.current;
    const svg = ref.current;
    if (!film || !svg || paused) return;
    const dial = svg.closest('.origin-field')?.querySelector('.origin-dial');
    const paths = Array.from(svg.querySelectorAll('path'), (path) => ({
      path,
      name: path.dataset.lead as Lead,
    }));
    const draw = (time: number) => {
      const turn = film.duration ? time / film.duration : 0;
      const lines = leads(turn);
      for (const { path, name } of paths) path.setAttribute('d', lines[name]);
      dial?.setAttribute('transform', `rotate(${turn * 360 - 90} 16 16)`);
    };
    if (!playing) {
      draw(0);
      return;
    }
    // Use the decoder clock rather than a second animation timeline. This
    // keeps the leaders fixed to their rings through stalls, seeks and loops.
    draw(film.currentTime);
    let frame: number;
    if (typeof film.requestVideoFrameCallback === 'function') {
      const update: VideoFrameRequestCallback = (_, { mediaTime }) => {
        draw(mediaTime);
        frame = film.requestVideoFrameCallback(update);
      };
      frame = film.requestVideoFrameCallback(update);
      return () => film.cancelVideoFrameCallback(frame);
    }
    const update = () => {
      draw(film.currentTime);
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  }, [video, playing, paused]);

  return (
    <svg ref={ref} viewBox="0 0 838 658" aria-hidden="true">
      <defs>
        <marker
          id="origin-pin"
          markerUnits="userSpaceOnUse"
          markerWidth="16"
          markerHeight="16"
          refX="8"
          refY="8"
        >
          <circle cx="8" cy="8" r="6" />
        </marker>
      </defs>
      {stages.map(([wide, small], i) => (
        <g key={wide} style={{ animationDelay: `${i * 300}ms` }} markerEnd="url(#origin-pin)">
          <path
            data-lead={wide}
            d={poster[wide]}
            pathLength="1"
            className={small ? 'origin-leads' : undefined}
          />
          {small && (
            <path
              data-lead={small}
              d={poster[small]}
              pathLength="1"
              className="origin-leads-small"
            />
          )}
        </g>
      ))}
    </svg>
  );
}
