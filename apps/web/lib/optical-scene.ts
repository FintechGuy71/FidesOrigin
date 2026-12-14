// A parallel camera looks down onto three rounded slabs. Units are relative
// to a square 1000-unit stage. Model coordinates (u,v) are on the glass,
// h is the height above the middle plate. No bitmap is used by this renderer.
type Point = [number, number];
type Stops = [number, string][];
type Paint = string | CanvasGradient;

function ramp(g: CanvasGradient, stops: Stops) {
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}

const tracks: Point[] = [
  [-188, 138],
  [-194, 70],
  [-120, 137],
  [-20, 172],
  [35, 119],
  [92, 62],
  [178, 108],
  [104, -25],
  [189, -39],
  [122, -156],
  [172, -86],
  [38, -161],
  [211, -128],
  [116, 219],
  [197, 168],
  [28, 222],
  [-99, 227],
];
const dots: Point[] = [];
for (let u = -10; u <= 10; u++) for (let v = -10; v <= 10; v++) dots.push([u * 21.5, v * 21.5]);

// Sample the rounded rim once. The extruded edge uses the same vertices
// as the top face so both silhouettes meet exactly at any rotation.
function contour(extent: number, radius: number) {
  const vertices: Point[] = [];
  for (let k = 0; k < 4; k++) {
    const u = (k === 0 || k === 3 ? 1 : -1) * (extent - radius);
    const v = (k < 2 ? 1 : -1) * (extent - radius);
    for (let i = 0; i <= 12; i++) {
      const a = (k + i / 12) * Math.PI * 0.5;
      vertices.push([u + radius * Math.cos(a), v + radius * Math.sin(a)]);
    }
  }
  return vertices;
}

const edge = contour(254, 29),
  bevel = contour(250, 26),
  rim = contour(243, 21);
const gate = contour(111, 5),
  gateInner = contour(102, 3);

function polygon(vertices: Point[], close = true) {
  const path = new Path2D();
  path.moveTo(...vertices[0]);
  for (let i = 1; i < vertices.length; i++) path.lineTo(...vertices[i]);
  if (close) path.closePath();
  return path;
}

// Color bands of the environment reflected in the polished and cobalt edges.
const clearEdge: Stops = [
  [0, "#354c87"],
  [0.008, "#ccfdff"],
  [0.013, "#163a82"],
  [0.024, "#030b28"],
  [0.028, "#3b91fc"],
  [0.03, "#e8ffff"],
  [0.043, "#1c4b89"],
  [0.057, "#638ded"],
  [0.067, "#a8dcff"],
  [0.075, "#1a4171"],
  [0.105, "#082051"],
  [0.148, "#124083"],
  [0.15, "#b3e2ff"],
  [0.159, "#5092d5"],
  [0.178, "#08204b"],
  [0.25, "#142d5b"],
  [0.3, "#204a99"],
  [0.335, "#b6eaff"],
  [0.341, "#f5ffff"],
  [0.36, "#3776ba"],
  [0.395, "#1a3b79"],
  [0.444, "#071c43"],
  [0.47, "#4f94df"],
  [0.484, "#edffff"],
  [0.496, "#3f94ec"],
  [0.5, "#0d45ba"],
  [0.521, "#05194a"],
  [0.532, "#86cdff"],
  [0.54, "#e7ffff"],
  [0.55, "#1f62bf"],
  [0.625, "#0a397e"],
  [0.674, "#88beff"],
  [0.689, "#163360"],
  [0.77, "#091435"],
  [0.79, "#6c9ad1"],
  [0.798, "#c3efff"],
  [0.81, "#234a86"],
  [0.87, "#0c2c6e"],
  [0.91, "#4761a0"],
  [0.932, "#0e245b"],
  [0.95, "#badfff"],
  [0.964, "#165ce7"],
  [0.969, "#f9ffff"],
  [0.972, "#265aa6"],
  [0.99, "#0e2359"],
  [1, "#8edfff"],
];
const blueEdge: Stops = [
  [0, "#47bdff"],
  [0.012, "#002680"],
  [0.037, "#1433e8"],
  [0.055, "#0056ff"],
  [0.071, "#1ef5ff"],
  [0.085, "#1266ff"],
  [0.16, "#003bbe"],
  [0.21, "#1132bc"],
  [0.32, "#001b8f"],
  [0.41, "#008cff"],
  [0.43, "#14dbff"],
  [0.46, "#004dff"],
  [0.482, "#0637fa"],
  [0.495, "#29ddff"],
  [0.506, "#0013bd"],
  [0.528, "#0026ad"],
  [0.539, "#92ffff"],
  [0.555, "#087aff"],
  [0.625, "#023aff"],
  [0.69, "#19a1ff"],
  [0.76, "#0026ee"],
  [0.813, "#003297"],
  [0.865, "#0765d9"],
  [0.882, "#6afaff"],
  [0.927, "#00169e"],
  [0.975, "#0053ef"],
  [0.99, "#071b92"],
  [1, "#39dbff"],
];

export function opticalRenderer(ctx: CanvasRenderingContext2D) {
  const stroke = (shape: Path2D, paint: Paint, width = 1) => {
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.stroke(shape);
  };
  const fill = (shape: Path2D, paint: Paint) => {
    ctx.fillStyle = paint;
    ctx.fill(shape);
  };
  const beam = (a: Point, b: Point, color: Paint, width = 1) => stroke(polygon([a, b], false), color, width);
  const linear = (a: Point, b: Point, stops: Stops) => ramp(ctx.createLinearGradient(...a, ...b), stops);
  const halo = (x: number, y: number, rx: number, ry: number, color: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, color);
    grad.addColorStop(1, "#0053fe00");
    ctx.fillStyle = grad;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  };
  const texture = document.createElement("canvas");
  texture.width = texture.height = 64;
  const brush = texture.getContext("2d");
  if (brush) {
    brush.fillStyle = ramp(brush.createRadialGradient(32, 32, 0, 32, 32, 32), [
      [0, "#fff"],
      [0.085, "#d3faff"],
      [0.16, "#85ceffdb"],
      [0.4, "#175dff52"],
      [1, "#005aff00"],
    ]);
    brush.fillRect(0, 0, 64, 64);
  }
  const spark = ([x, y]: Point, r: number) => ctx.drawImage(texture, x - r, y - r, 2 * r, 2 * r);

  return (time: number, tiltX: number, tiltY: number) => {
    ctx.clearRect(0, 0, 1000, 1000);
    ctx.lineJoin = "round";
    const yaw = Math.PI / 4 + tiltX * 0.128 + Math.sin(time * 0.205) * 0.024;
    const pitch = 0.452 + tiltY * 0.051 + Math.sin(time * 0.34) * 0.011;
    const c = Math.cos(yaw),
      s = Math.sin(yaw);
    const elevation = Math.sqrt(1 - pitch * pitch);
    const gap = 225 + Math.sin(time * 0.66) * 5;
    const thickness = 33 * elevation;
    const project = (u: number, v: number, h: number): Point => [
      500 + u * c - v * s,
      475 + (u * s + v * c) * pitch - h * elevation,
    ];
    const sweep = Math.sin(time * 0.38) * 42 + tiltX * 78;
    const glint = linear(
      [119 + sweep, 0],
      [885 + sweep, 0],
      [
        [0, "#9cdaff"],
        [0.11, "#c7fbff"],
        [0.22, "#286deb"],
        [0.35, "#f8ffff"],
        [0.48, "#6a9cfc"],
        [0.52, "#ffffff"],
        [0.6, "#66deff"],
        [0.79, "#f7ffff"],
        [1, "#649cff"],
      ],
    );

    // Conductors enter the base plane from both sides.
    halo(500, 570, 469, 405, "#0434ac6e");
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i < 10; i++) {
        const lane = -195 + i * 16;
        const at = (n: number) => (side ? project(n, lane, -gap - 37) : project(lane, n, -gap - 37));
        const start = at(502),
          end = at(251);
        beam(
          start,
          end,
          linear(start, end, [
            [0, "#2e93ff00"],
            [0.46, i % 3 ? "#4c89ce6e" : "#559fff"],
            [1, "#539cff6b"],
          ]),
          i % 3 ? 0.85 : 1.4,
        );
        if (i % 3 === 1) spark(at(488 - ((time * 0.25 + 0.347 * i) % 1) * 236), 11);
      }
    }

    for (const level of [-1, 0, 1]) {
      const mid = level === 0,
        top = level === 1;
      const h = level * gap;
      const centerY = project(0, 0, h)[1];
      const map = ([u, v]: Point) => project(u, v, h);
      const shape = edge.map(map);
      const face = polygon(shape),
        inner = polygon(bevel.map(map));
      const bottom = polygon(shape.map(([x, y]) => [x, y + thickness]));
      const X = shape.map(([x]) => x);
      const min = Math.min(...X),
        max = Math.max(...X);
      const left = X.indexOf(min),
        right = X.indexOf(max);
      const front = shape.slice(right).concat(shape.slice(0, left + 1));
      const lip = polygon(front, false);
      const strip = (y0: number, y1: number) =>
        polygon([
          ...front.map(([x, y]): Point => [x, y + y0]),
          ...front.map(([x, y]): Point => [x, y + y1]).reverse(),
        ]);

      if (mid) halo(500, centerY, 409, 242, "#053bce73");
      // Underside, back wall and a reflective ribbon around the front edge.
      fill(bottom, mid ? "#0031ada6" : top ? "#487bdf29" : "#00153a94");
      stroke(bottom, mid ? "#1983ff" : glint, 1.5);
      const offset = (c - s) * (254 - 29) * 0.89 + sweep * 0.115;
      const sideLight = linear([min + offset, 0], [max + offset, 0], mid ? blueEdge : clearEdge);
      fill(strip(0, thickness), sideLight);
      fill(strip(3, thickness - 2.5), mid ? "#04097645" : top ? "#296bb658" : "#020d29a6");
      fill(strip(thickness - 4, thickness), mid ? "#1eaaff61" : "#aff3ff50");
      stroke(lip, glint, 2.1);
      stroke(strip(1.4, thickness - 1.4), mid ? "#56cdffb0" : "#d4f4ff92", 1);

      // Tinted glass, a narrow machined bevel and the internal reflection.
      fill(
        face,
        linear(
          [306, centerY - 141],
          [663, centerY + 141],
          mid
            ? [
                [0, "#02118fbc"],
                [0.27, "#073ad4a6"],
                [0.55, "#075cffa1"],
                [1, "#092ce2a2"],
              ]
            : top
              ? [
                  [0, "#3063a757"],
                  [0.2, "#619cff42"],
                  [0.4, "#19479964"],
                  [0.74, "#1f54b539"],
                  [1, "#62beff8f"],
                ]
              : [
                  [0, "#081835ba"],
                  [0.44, "#0a298cb3"],
                  [0.65, "#11317cc2"],
                  [1, "#040d29d3"],
                ],
        ),
      );
      stroke(face, mid ? "#008cff" : glint, 2);
      stroke(inner, mid ? "#9bedff" : "#cae8ffcb", 1.15);
      stroke(polygon(rim.map(map)), mid ? "#085bff" : "#90c3ff5a", 0.9);
      ctx.save();
      ctx.clip(face);
      ctx.globalCompositeOperation = "lighter";

      if (top) {
        const tracer = ((time * 0.145) % 1) * 815 - 385;
        ctx.fillStyle = "#bbe3ff";
        for (const point of dots) {
          const [x, y] = map(point);
          const crossing = Math.max(0, 1 - Math.abs(x - 500 + (y - centerY) * 0.5 - tracer) / 65);
          ctx.globalAlpha = 0.52 + 0.34 * Math.sin((x + y) * 0.043) ** 2;
          ctx.fillRect(x - 0.93, y - 0.93, 1.86, 1.86);
          if (crossing > 0.06) spark([x, y], crossing * 8);
        }
        ctx.globalAlpha = 1;
        for (let i = 0; i < 3; i++) {
          const u = 39 + i * 18;
          stroke(
            polygon(
              (
                [
                  [u, -242],
                  [u, -125],
                  [u - 49, -76],
                  [u - 49, -31],
                ] as Point[]
              ).map(map),
              false,
            ),
            "#d3edffad",
            1.13,
          );
          stroke(
            polygon(
              (
                [
                  [-241, u],
                  [-113, u],
                  [-71, u - 42],
                  [-42, u - 42],
                ] as Point[]
              ).map(map),
              false,
            ),
            "#bbdaffad",
            1.12,
          );
        }
        halo(521, centerY + 151, 169, 99, "#428eff6e");
      } else if (mid) {
        for (let i = -10; i <= 10; i++) {
          beam(project(i * 23, -237, h), project(i * 23, 237, h), "#2d67ff3c");
          beam(project(-237, i * 23, h), project(237, i * 23, h), "#187cff2a");
        }
        halo(500, centerY + 51, 260, 156, "#0354ff78");
        const window = polygon(gate.map(map));
        stroke(window, "#2d91ff5e", 15);
        fill(
          window,
          linear(
            [500, centerY - 70],
            [500, centerY + 70],
            [
              [0, "#005cea30"],
              [0.63, "#069bff59"],
              [1, "#afffff"],
            ],
          ),
        );
        stroke(window, "#56b6ff", 1.4);
        stroke(polygon(gateInner.map(map)), "#d6ffff", 1.05);
        halo(500, centerY + 61, 113, 57, "#3fb5ffea");
        spark(project(105, 105, h), 48);
      } else {
        for (let i = -16; i <= 16; i++) {
          const a = project(-235, i * 14, h),
            b = project(235, i * 14, h);
          beam(
            a,
            b,
            linear(a, b, [
              [0, "#205cff00"],
              [0.35, "#158aff59"],
              [0.81, "#4e9cfebf"],
              [1, "#7838db18"],
            ]),
            1,
          );
        }
        halo(500, centerY - 12, 290, 109, "#002ea45b");
        halo(415 + sweep, centerY + 52, 178, 31, "#3789dc4d");
      }

      const refraction = linear(
        [125 + sweep, centerY - 81],
        [827 + sweep, centerY + 47],
        [
          [0, "#bce5ff00"],
          [0.15, "#83c7ff0a"],
          [0.24, "#d8faff26"],
          [0.255, "#a3deff00"],
          [0.55, "#c2f0ff00"],
          [0.77, "#a9e2ff14"],
          [0.78, "#cdf4ff00"],
          [1, "#9adaff11"],
        ],
      );
      fill(face, refraction);
      ctx.restore();
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      stroke(lip, mid ? "#43caff" : "#95c7ffa6", 1.35);
      const corner = project(245, 245, h);
      spark(corner, mid ? 26 : 15);
      const u = Math.sin(time * 0.51 + level * 2.3) * 190;
      spark(project(u, 253, h), mid ? 18 : 11);
      spark(project(253, -u, h), mid ? 19 : 12);
      // Signals are clipped by the surface above them, then reappear through
      // the transparent plate. Their footprint follows the moving camera.
      if (!top) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        tracks.forEach(([u, v], i) => {
          ctx.globalAlpha = i % 4 === 0 ? 1 : 0.76;
          const a = project(u, v, h),
            b = project(u, v, h + gap - 30);
          const t = (time * 0.29 + 0.387 * i) % 1;
          beam(a, b, i % 3 ? "#489aff8f" : "#97daffc9", i % 3 ? 0.86 : 1.25);
          if (i % 3 === 0) beam(a, b, "#167cff3a", 5);
          spark(a, 9 + (i % 3) * 3.25);
          spark(project(u, v, h + (gap - 30) * t), 6 + 11 * Math.sin(t * Math.PI));
        });
        ctx.restore();
      }
      if (mid) halo(corner[0], corner[1] + 12, 138, 36, "#0072ff8c");
      ctx.restore();
    }
  };
}
