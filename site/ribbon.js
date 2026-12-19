// The ribbon of the opening: a band of fabric that twists as it falls. Without WebGL the page is
// plain white there, and it stands still for people who asked for less motion.

const canvas = document.querySelector('#ribbon');
const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true });

const VERTEX = `
attribute vec2 at;          // along the band 0..1, across it -1..1
uniform float time;
uniform float layer;        // 0 is the band in front, 1 the one behind
varying vec2 place;
varying float turn;

vec2 bezier(vec2 a, vec2 b, vec2 c, vec2 d, float t) {
  float s = 1.0 - t;
  return s*s*s*a + 3.0*s*s*t*b + 3.0*s*t*t*c + t*t*t*d;
}

void main() {
  float u = at.x;
  float wave = sin(u * 5.0 + time * 0.35 + layer * 2.0) * 0.018;
  vec2 front = bezier(vec2(0.60, -0.16), vec2(0.70, 0.30), vec2(0.99, 0.40), vec2(0.955, 1.12), u);
  vec2 behind = bezier(vec2(0.86, -0.16), vec2(0.88, 0.25), vec2(1.06, 0.42), vec2(1.00, 1.12), u);
  vec2 middle = mix(front, behind, layer) + vec2(wave, wave * 0.5);

  turn = mix(0.12, 2.35, smoothstep(0.05, 1.0, u)) + layer * 0.9 + sin(time * 0.22 + u * 2.5) * 0.10;
  float width = mix(0.245, 0.075, smoothstep(0.0, 0.95, u)) * (1.0 - layer * 0.25);
  vec2 point = middle + at.y * width * vec2(cos(turn), sin(turn) * -0.95);

  place = vec2(u, at.y * 0.5 + 0.5);
  float depth = at.y * sin(turn) * 0.3 + layer * 0.5;
  gl_Position = vec4(point.x * 2.0 - 1.0, 1.0 - point.y * 2.0, depth, 1.0);
}`;

const FRAGMENT = `
precision highp float;
uniform float time;
uniform float layer;
varying vec2 place;
varying float turn;

float random(float x) { return fract(sin(x * 127.1) * 43758.5453); }
float threads(float x) { float i = floor(x); return mix(random(i), random(i + 1.0), smoothstep(0.0, 1.0, fract(x))); }

void main() {
  float u = place.x;
  float v = clamp(place.y + sin(u * 4.0 + time * 0.18) * 0.07 + layer * 0.35, 0.0, 1.0);

  vec3 sky = vec3(0.70, 0.85, 1.00);
  vec3 violet = vec3(0.55, 0.50, 1.00);
  vec3 pink = vec3(1.00, 0.47, 0.86);
  vec3 coral = vec3(1.00, 0.42, 0.27);
  vec3 amber = vec3(1.00, 0.64, 0.24);

  vec3 colour = mix(sky, violet, smoothstep(0.00, 0.26, v));
  colour = mix(colour, pink, smoothstep(0.18, 0.46, v + u * 0.22));
  colour = mix(colour, coral, smoothstep(0.46, 0.70, v));
  colour = mix(colour, amber, smoothstep(0.66, 0.98, v));

  // Fine threads along the band, and light where it faces the viewer.
  float thread = threads(place.y * 210.0) * 0.6 + threads(place.y * 47.0) * 0.4;
  colour += (thread - 0.5) * 0.085;
  float facing = abs(cos(turn + (place.y - 0.5) * 1.1));
  colour = mix(colour * vec3(0.90, 0.80, 0.96), colour, smoothstep(0.0, 0.55, facing));
  colour += smoothstep(0.82, 1.0, facing) * 0.07;

  // The long edge is soft where only the page is behind it. At the folds it would show as a white line.
  float edge = mix(smoothstep(0.0, 0.035, place.y), 1.0, smoothstep(0.25, 0.45, u));
  gl_FragColor = vec4(clamp(colour, 0.0, 1.0) * edge, edge);
}`;

function start() {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);

  const [ALONG, ACROSS] = [160, 36];
  const corners = [];
  const corner = (i, j) => corners.push(i / ALONG, (j / ACROSS) * 2 - 1);
  for (let i = 0; i < ALONG; i++) {
    for (let j = 0; j < ACROSS; j++) {
      corner(i, j); corner(i + 1, j); corner(i, j + 1);
      corner(i, j + 1); corner(i + 1, j); corner(i + 1, j + 1);
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, 'at');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const [time, layer] = ['time', 'layer'].map((name) => gl.getUniformLocation(program, name));
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  let now = 0;
  const draw = () => {
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(time, now / 1000);
    for (const each of [1, 0]) {
      gl.uniform1f(layer, each);
      gl.drawArrays(gl.TRIANGLES, 0, corners.length / 2);
    }
  };
  const resize = () => {
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = canvas.clientWidth * scale;
    canvas.height = canvas.clientHeight * scale;
    gl.viewport(0, 0, canvas.width, canvas.height);
    draw();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = true;
  let last;
  const frame = (stamp) => {
    if (!visible || still.matches) { last = undefined; return; }
    now += Math.min(stamp - (last ?? stamp), 100);
    last = stamp;
    draw();
    requestAnimationFrame(frame);
  };
  const go = () => { if (last === undefined) requestAnimationFrame(frame); };
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) go(); }).observe(canvas);
  still.addEventListener('change', go);
}

if (gl) start();
