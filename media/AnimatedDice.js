import {dontInline} from "/src/utils/utils.js";

dontInline();

/**
 * Open an interactive check. Confirm to resolve the selected roll plus all additions.
 * @param {{title1?:string,title2?:string,description?:string,difficulty?:number,count?:number,sides?:number,additions?:Array<{name:string,delta:number}>,advantage?:'normal'|'advantage'|'disadvantage'}} options
 * @returns {Promise<number[]>}
 */
export default async function rollDice({
  title1 = 'CHECK',
  title2 = '检定',
  description = '',
  difficulty,
  count = 1,
  sides = 20,
  additions = [],
  advantage = 'normal'
} = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isSafeInteger(sides) || sides < 2 || !Number.isSafeInteger(count * sides)) throw new RangeError('骰子数量为 1–100，面数至少为 2，合计须在安全整数范围内');
  if (!['normal', 'advantage', 'disadvantage'].includes(advantage) || advantage !== 'normal' && count !== 1) throw new RangeError('优势与劣势仅支持 count: 1');
  if (difficulty != null && !Number.isFinite(difficulty)) throw new TypeError('难度必须是数值');
  additions = additions.map(({
    name,
    delta
  }) => {
    if (!Number.isSafeInteger(delta)) throw new TypeError('加值必须是整数');
    return {
      name: String(name),
      delta
    };
  });
  if (!Number.isSafeInteger(additions.reduce((s, a) => s + Math.abs(a.delta), count * sides))) throw new RangeError('分值超出安全范围');
  const bonus = additions.reduce((s, a) => s + a.delta, 0),
    signed = n => n >= 0 ? '+' + n : String(n);
  const rule = advantage === 'normal' ? '' : advantage === 'advantage' ? '优势 · 取高' : '劣势 · 取低',
    actualCount = rule ? 2 : count,
    crystalMode = ![2, 4, 6, 8, 10, 12, 20, 100].includes(sides) || sides === 100 && count > 1;
  return new Promise((resolve, reject) => {
    const host = document.createElement('div');
    try {
      const root = host.attachShadow({
        mode: 'open'
      });
      root.innerHTML = `<style>
*{box-sizing:border-box}
button{cursor:pointer;font:inherit;color:inherit;background:none;border:none}
header{padding:16px 5%;border-bottom:1px solid #ffffff18;color:#c3d4cd}
header b{color:#e8c997;font:24px Georgia}article{width:min(90%,760px);margin:6vh auto}aside{text-align:right;margin:32px 0;color:#add5cb}
p{margin:7px 0 20px}
small{color:#ccb890;letter-spacing:2px}#card{border:1px solid #ae905e66;background:#b3965610;padding:14px 20px;margin:22px 0;border-radius:10px}
#again{border:1px solid #b49966;padding:7px 23px;color:#ecd59f;border-radius:5px}
#veil{position:fixed;inset:0;overflow:auto;background:radial-gradient(ellipse at 50% 45%,#134141,#07171d85 46%,#00000000 88%);transition:opacity .45s;--gold:#efce8d;--size:min(52svh,90vw,510px);color:#f6e5bc;font-family:Georgia,'Songti SC',SimSun,serif;text-align:center}
#veil.closed{opacity:0;pointer-events:none}
#veil.fail{--gold:#ff9880;background:radial-gradient(ellipse,#442627,#0d1119a7 46%,#00000000 88%)}
.scene{position:relative;min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 0;gap:clamp(8px,1.6vh,22px)}
.kicker{font:12px Georgia;letter-spacing:5px;color:#d0b681;display:flex;align-items:center;gap:14px}
.kicker:before,.kicker:after{content:'';width:65px;height:1px;background:linear-gradient(90deg,transparent,#c39c56)}
.kicker:after{transform:rotate(180deg)}h1{font-size:clamp(26px,4vh,40px);letter-spacing:.24em;text-indent:.24em;margin:0;font-weight:500;line-height:1.32}
.desc{font-size:15px;color:#b1c7c1;letter-spacing:2px}.wheel{width:var(--size);height:var(--size);position:relative;background:radial-gradient(closest-side,#1f766673,#0c363b88 64%,transparent)}
#ring,#die{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
#ring{color:var(--gold);filter:drop-shadow(0 0 7px #ffb94130)}
#hit{position:absolute;inset:21%;border-radius:50%;outline-offset:8px}
.target,.prompt{position:absolute;left:50%;transform:translateX(-50%);white-space:nowrap;background:radial-gradient(closest-side,#0a2227 65%,transparent);width:52%;line-height:1.2}
.target{top:1%;font:13px/1.2 system-ui;letter-spacing:3px;color:#ccb58a}.target b{display:block;letter-spacing:0;font:clamp(27px,4.5vh,44px) Georgia;color:#fff0c7}
.prompt{bottom:5%;letter-spacing:3px;font-size:clamp(15px,2.3vh,22px);color:var(--gold);text-shadow:0 0 16px #ffe68d99;padding:9px 0}
.stats{display:flex;align-items:center;gap:clamp(19px,5vw,52px);color:#a9bfb7;font:14px system-ui;letter-spacing:2px}
.stats b{display:block;font:26px Georgia;letter-spacing:0;color:#f4d99e;margin-bottom:5px}
.stats i{height:36px;width:1px;background:linear-gradient(transparent,#bf995b,transparent)}
#action{margin-top:11px;position:relative;width:224px;height:49px;line-height:1;letter-spacing:4px;text-indent:4px;background:linear-gradient(#234441,#10282b);border:1px solid #c8a265;outline:1px solid #c8a26555;outline-offset:4px;transition:.2s}
#action:before,#action:after{content:'◆';position:absolute;left:-11px;top:17px;color:#edcd8c;font-size:14px}
#action:after{left:auto;right:-12px}
#action:hover{background:#37534c;box-shadow:0 0 30px #e9c27133}
.done .prompt{font-weight:bold;font-size:clamp(19px,2.9vh,28px)}#hit:disabled{cursor:default}.done #ring{filter:drop-shadow(0 0 10px var(--gold))}
@media(max-height:650px){.desc,.kicker{display:none}.scene{gap:7px;padding:13px 0}}@media(max-width:500px){.desc{font-size:13px}.scene{gap:20px}}
#die{inset:20%;width:60%;height:60%}.fly{position:absolute;pointer-events:none;color:#fff1b6;font:bold 31px Georgia;text-shadow:0 0 12px #ffb73b;z-index:2}
.spent b{opacity:.36}.stats{gap:38px}
.wheel:before{content:'';position:absolute;inset:39% 22% 17%;background:radial-gradient(ellipse,#000b,transparent 70%)}
@media(prefers-reduced-motion:no-preference){.waiting #die{animation:float 3s ease-in-out infinite alternate}@keyframes float{to{transform:translateY(-3%)}}}
.controls{position:relative}#kind{position:absolute;left:calc(100% + 18px);top:19px;color:#e9cd92;background:#101e21;border:1px solid #917b54;border-radius:4px;font:15px Georgia;padding:6px;cursor:pointer}
#kind:disabled{visibility:hidden}#die{transition:scale .24s ease}
.waiting .wheel:has(#hit:is(:hover,:focus-visible)) #die{scale:1.09}@media(max-width:420px){#action{width:168px}#kind{left:calc(100% + 10px);padding:4px}
.controls:has(#kind:enabled){margin-right:58px}}
#veil{transition:opacity .45s,--gold .62s}
@property --gold{syntax:'<color>';inherits:true;initial-value:#efce8d}
#note,#details{font:14px/1.5 system-ui;color:#d7c298}
#note:empty{display:none}
#details{width:min(90vw,440px)}
summary{cursor:pointer}
#breakdown{max-height:125px;overflow:auto;color:#b5cdc9}
.controls{display:flex;align-items:center;gap:15px;flex-wrap:wrap;justify-content:center}
.controls #kind{position:static;margin-top:10px}
.controls #kind:disabled,#qty:has(input:disabled){display:none}
#qty{margin-top:10px;font:14px system-ui}
#n{background:#101e21;color:#f3d79e;width:63px;border:1px solid #917b54;padding:6px;font:16px Georgia;border-radius:4px}
.scene .controls:has(#kind:enabled){margin-right:0}
@media(max-width:490px){.controls #action{width:145px}.controls{gap:11px}#n{width:50px}.scene{gap:12px}}.scene{padding-bottom:24px} dialog{border:0;padding:0;background:none;color:inherit}dialog::backdrop{background:none}.stats{flex-wrap:wrap;justify-content:center;gap:20px;max-width:min(90vw,560px)}.stats[hidden]{display:none}#veil{font-size:16px;line-height:1.65;overscroll-behavior:contain}.desc{max-width:90vw;overflow-wrap:anywhere}  .scene{gap:clamp(8px,1.2vh,15px)}.target{position:static;transform:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:auto;background:none;line-height:1.15}.target[hidden]{display:none}.target b{font:clamp(29px,4.5vh,42px)/1 Georgia;letter-spacing:0}.wheel{margin-top:6px;isolation:isolate}#die{z-index:1}#hit{z-index:2}.prompt{z-index:2;background:none;bottom:2%}#veil{--size:min(48svh,90vw,510px)}dialog[open]{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;overflow:visible}
#info{position:relative;width:min(92vw,480px);height:26px;flex:none;display:flex;align-items:center;justify-content:center;gap:8px;z-index:4}
#info[hidden]{display:none}
#info #note{min-width:0;white-space:nowrap;overflow:auto;scrollbar-width:none}
#info #details{width:auto;flex:none}
#info summary{white-space:nowrap;line-height:26px}
#info #breakdown{position:absolute;bottom:calc(100% + 8px);left:0;right:0;box-sizing:border-box;max-height:min(160px,30svh);overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;border:1px solid #977948;border-radius:10px;background:#0a2025fa;box-shadow:0 5px 24px #0008;padding:12px 16px;line-height:1.8}
@media(max-width:540px){#info.with-rule{height:50px;flex-direction:column;gap:0}#info #note{max-width:100%}}
</style><dialog><div id=veil role=dialog aria-label=''><div class=scene><div class=kicker>DECEPTION</div><h1></h1><div class=desc></div><div class=target>难度等级<b id=dc></b></div><div class=wheel><svg id=ring viewBox='-250 -250 500 500' fill='none' stroke='currentColor'></svg><canvas id=die width=420 height=420></canvas><button id=hit aria-label="投掷"></button><div class=prompt id=promptText></div></div><div class=stats></div><div id=info><div id=note></div><details id=details hidden><summary>投掷明细</summary><div id=breakdown></div></details></div><div class=controls><button id=action></button></div></div></div>
</dialog>`;
      const dialog = root.querySelector('dialog');
      dialog.oncancel = e => e.preventDefault();
      root.querySelector('.kicker').textContent = title1;
      root.querySelector('h1').textContent = title2;
      root.querySelector('.desc').textContent = description;
      root.querySelector('#veil').setAttribute('aria-label', title2);
      const stats = root.querySelector('.stats');
      stats.hidden = !additions.length;
      additions.forEach(({
        name,
        delta
      }, i) => {
        let item = document.createElement('div'),
          b = document.createElement('b');
        item.id = 'add' + i;
        b.textContent = signed(delta);
        item.append(b, name);
        stats.append(item);
      });
      document.body.append(host);
      dialog.showModal();
      const $ = id => root.getElementById(id),
        c = $('die').getContext('2d'),
        tau = 2 * Math.PI,
        {
          sin,
          cos,
          abs,
          sqrt
        } = Math;
      const sub = (a, b) => a.map((x, i) => x - b[i]),
        dot = (a, b) => a.reduce((v, x, i) => v + x * b[i], 0),
        cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a],
        unit = a => a.map(x => x / Math.hypot(...a)),
        mean = p => [0, 1, 2].map(i => p.reduce((a, b) => a + b[i], 0) / p.length);
      function solid(k) {
        let v = [],
          g = (1 + sqrt(5)) / 2;
        for (let x of [-1, 1]) for (let y of [-1, 1]) {
          if ([4, 6, 12].includes(k)) for (let z of [-1, 1]) if (k !== 4 || x * y * z === 1) v.push([x, y, z]);
          if (k === 20 || k === 12) {
            let a = k === 20 ? x : x / g,
              b = g * y;
            v.push([0, a, b], [b, 0, a], [a, b, 0]);
          }
        }
        if (k === 8) for (let a of [-1, 1]) v.push([a, 0, 0], [0, a, 0], [0, 0, a]);
        if (k === 10) {
          let h = (1 - cos(Math.PI / 5)) / (1 + cos(Math.PI / 5)) * 1.22;
          v = [[0, 0, 1.22], [0, 0, -1.22]];
          for (let i = 0; i < 10; i++) v.push([cos(tau * i / 10), sin(tau * i / 10), i % 2 ? h : -h]);
        }
        let scale = Math.max(...v.map(p => Math.hypot(...p)));
        v = v.map(p => p.map(x => x / scale));
        let faces = [],
          seen = new Set();
        for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) for (let l = j + 1; l < v.length; l++) {
          let z = unit(cross(sub(v[j], v[i]), sub(v[l], v[i])));
          if (dot(z, v[i]) < 0) z = z.map(x => -x);
          let d = v.map(p => dot(z, sub(p, v[i])));
          if (Math.max(...d) > 1e-5) continue;
          let ids = d.flatMap((x, i) => abs(x) < 1e-5 ? [i] : []);
          if (seen.has(ids.join())) continue;
          seen.add(ids.join());
          let p = ids.map(i => v[i]),
            o = mean(p),
            y = unit(sub(o, p[k === 10 ? p.findIndex(q => abs(q[2]) > .99) : 0])),
            x = cross(y, z),
            angle = a => Math.atan2(dot(y, sub(a, o)), dot(x, sub(a, o)));
          p.sort((a, b) => angle(a) - angle(b));
          if (k === 6) {
            x = unit(sub(p[1], p[0]));
            y = cross(z, x);
          }
          faces.push({
            p,
            o,
            x,
            y,
            z
          });
        }
        let base = faces[0];
        return faces;
      }
      const models = {};
      for (let k of [4, 6, 8, 10, 12, 20]) models[k] = solid(k);
      function path(ctx, p) {
        ctx.beginPath();
        p.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        ctx.closePath();
      }
      function circle(ctx, x, y, r, fill) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, tau);
        fill ? ctx.fill() : ctx.stroke();
      }
      const glyphs = new Map();
      let scoreEm = 0;
      // Store the displayed score's em in backing pixels, including the face projection.
      function rememberScoreSize(em) {
        const {c: skew, d: scale} = c.getTransform();
        scoreEm = em * Math.hypot(skew, scale);
      }
      function drawFaceNumber(num, size, triangle, front) {
        const text = String(num),
          mark = num === 6 || num === 9;
        c.font = 'bold 100px Georgia';
        c.textAlign = 'left';
        c.textBaseline = 'alphabetic';
        if (!glyphs.has(text)) glyphs.set(text, c.measureText(text));
        const m = glyphs.get(text),
          w = m.actualBoundingBoxRight + m.actualBoundingBoxLeft,
          h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
        const height = triangle ? 62 : 66,
          scale = height / h;
        c.scale(size / 100, size / 100);
        c.translate(0, triangle ? -5 : 0);
        c.save();
        c.scale(Math.min(scale, (triangle ? 90 : 110) / w), scale);
        if (front && mode !== 'wait') rememberScoreSize(100);
        c.fillText(text, (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
        c.restore();
        if (mark) c.fillRect(-17, height / 2 + 7, 34, 4);
      }
      function gem(k, value, X, Y, r, A, B, index, part) {
        let faces = models[k],
          base = faces[0],
          C = 0;
        function rot(p) {
          let x = dot(p, base.x),
            y = dot(p, base.y),
            z = dot(p, base.z);
          [y, z] = [y * cos(A) - z * sin(A), z * cos(A) + y * sin(A)];
          [x, z] = [x * cos(B) + z * sin(B), z * cos(B) - x * sin(B)];
          return [x * cos(C) - y * sin(C), x * sin(C) + y * cos(C), z];
        }
        let hue = [173, 207, 266, 348, 185, 234][index % 6];
        c.save();
        c.translate(X, Y);
        c.scale(r, r);
        c.lineJoin = 'round';
        for (let [i, f] of faces.entries()) {
          let normal = rot(f.z);
          if (normal[2] <= 0) continue;
          let p = f.p.map(rot),
            o = rot(f.o),
            x = rot(f.x),
            y = rot(f.y),
            L = dot(normal, [-.42, -.65, .63]),
            light = 19 + L * 15 + normal[2] * 6;
          let grad = c.createLinearGradient(o[0] - .35, o[1] - .55, o[0] + .22, o[1] + .41);
          grad.addColorStop(0, `hsl(${hue - 7} 68% ${light + 16}%)`);
          grad.addColorStop(.52, `hsl(${hue} 75% ${light}%)`);
          grad.addColorStop(1, `hsl(${hue + 12} 84% ${Math.max(7, light - 14)}%)`);
          path(c, p);
          c.fillStyle = grad;
          c.fill();
          c.strokeStyle = '#352316';
          c.lineWidth = .035;
          c.stroke();
          c.strokeStyle = L > .5 ? '#fff0bb' : L > 0 ? '#deaf63' : '#87613c';
          c.lineWidth = .019;
          c.stroke();
          path(c, p.map(q => q.map((v, j) => v * .88 + o[j] * .12)));
          c.lineWidth = .007;
          c.strokeStyle = '#ffecad8a';
          c.stroke();
          c.save();
          path(c, p);
          c.clip();
          c.transform(...x.slice(0, 2), ...y.slice(0, 2), o[0], o[1]);
          c.fillStyle = '#fff1c6';
          c.shadowColor = '#201505';
          c.shadowBlur = 2;
          c.shadowOffsetY = 1;
          let num = i === 0 && !grouped() ? topScore : (value + i - 1) % k + 1;
          if (part) num = part === 1 ? String(num % 10) + '0' : num % 10;
          if (!i && failed) {
            c.fillStyle = `rgb(255 ${241 - 170 * red} ${198 - 135 * red})`;
            c.shadowBlur = 2 + 3 * red;
          }
          const size = {
            4: .72,
            6: .78,
            8: .56,
            10: .46,
            12: .55,
            20: i === 0 ? .47 : .405
          }[k];
          drawFaceNumber(num, size, k === 4 || k === 8 || k === 20, i === 0);
          c.restore();
        }
        c.restore();
      }
      let art = '';
      for (let r of [157, 161, 189, 207, 212, 228, 233]) art += `<circle r="${r}" opacity="${r === 212 ? .72 : .28}"/>`;
      for (let i = 0; i < 120; i++) {
        let a = i * 3;
        if (i % 60 < 7 || i % 60 > 53) continue;
        art += `<g transform="rotate(${a})"><path d="M0 190V${i % 5 ? 196 : 204}" opacity=".63"/>`;
        if (i % 10 === 0) art += '<path d="M0 165L5 175L0 185L-5 175Z M0 169V181 M-24 213Q0 245 24 213" opacity=".75"/>';
        if (i % 30 === 0) art += '<path d="M0 142L10 206L48 217L10 224L0 250L-10 224L-48 217L-10 206Z" fill="#122a2b"/><path d="M0 167L5 215L0 239L-5 215Z" fill="currentColor"/>';
        art += '</g>';
      }
      $('ring').innerHTML = art;
      let dc = difficulty,
        red = 0,
        ia = 0,
        ib = 0,
        lastFrame = -100;
      function idle(t) {
        if (mode !== 'wait') return;
        if (t - lastFrame >= 32) {
          lastFrame = t;
          const amplitude = crystalMode ? 1.6 : sides === 4 ? 2.7 : sides === 6 ? 1.9 : 1;
          ia = .13 * amplitude * Math.sin(t * .0011);
          ib = .2 * amplitude * Math.sin(t * .00083);
          render(ia, ib);
        }
        raf = requestAnimationFrame(idle);
      }
      function tint() {
        const begin = performance.now();
        function frame(t) {
          let u = Math.min(1, Math.max(0, (t - begin) / 680));
          red = u * u * (3 - 2 * u);
          render();
          if (u < 1) raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
      }
      let mode,
        value,
        topScore,
        failed,
        raf,
        start,
        run = 0;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      let rolls = [],
        merged = false,
        limit = 6;
      const grouped = () => actualCount > 1 || sides === 100;
      function pair(v) {
        return [Math.floor(v % 100 / 10), v % 10];
      }
      function pieces() {
        return rolls.slice(0, limit).flatMap(v => crystalMode ? [v] : sides === 100 ? pair(v) : [v]);
      }
      function badge(x, y, r, txt, tilt = 0, silver = false) {
        c.save();
        c.translate(x, y);
        c.rotate(-.12 * sin(tilt));
        let squash = abs(cos(tilt));
        c.fillStyle = '#77471e';
        c.fillRect(-r, -.045 * r, 2 * r, .09 * r);
        c.scale(r, r * Math.max(.045, squash));
        const g = c.createLinearGradient(-1, -1, 1, 1);
        [silver ? '#647789' : '#925321', silver ? '#f1ffff' : '#fff2ac', silver ? '#7e9aa4' : '#cd8735', silver ? '#e0ebf2' : '#ffdf81'].forEach((col, i) => g.addColorStop(i / 3, col));
        c.fillStyle = g;
        circle(c, 0, 0, 1, true);
        c.strokeStyle = '#fff0ba';
        c.lineWidth = .018;
        circle(c, 0, 0, .97);
        c.fillStyle = merged ? '#123736' : silver ? '#284456' : '#703c1d';
        circle(c, 0, 0, .83, true);
        circle(c, 0, 0, .78);
        c.fillStyle = '#fff1bd';
        for (let j = 0; j < 36; j++) circle(c, .906 * cos(j * tau / 36), .906 * sin(j * tau / 36), .019, true);
        if (failed) c.fillStyle = 'rgb(255 ' + (241 - 170 * red) + ' ' + (198 - 135 * red) + ')';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = 'bold .85px Georgia';
        if (merged) rememberScoreSize(.85);
        c.fillText(txt, 0, 0, 1.32);
        c.font = '.22px Georgia';
        c.fillText(merged ? '✦' : silver ? '☾' : '☀', 0, -.54);
        c.fillText('✧', 0, .54);
        c.restore();
      }
      // 非标准骰：凸六棱双尖水晶。投影前在三维空间旋转，破碎时沿原有晶面分离。
      const facets = [];
      if (crystalMode) {
        const ring = y => Array.from({
          length: 6
        }, (_, i) => [67 * sin(i * tau / 6), y, 67 * cos(i * tau / 6)]);
        const top = ring(-35),
          base = ring(35);
        for (let i = 0; i < 6; i++) {
          const j = (i + 1) % 6;
          facets.push([[0, -96, 0], top[i], top[j]], [top[i], base[i], base[j], top[j]], [base[i], [0, 96, 0], base[j]]);
        }
      }
      let fracture = 0,
        charge = 0;
      function crystal(x, y, r, a, b, score, index) {
        const t = fracture,
          burst = 1 - (1 - t) ** 3;
        const pitch = a * (index % 2 ? -1 : 1),
          yaw = b + .32 + index * .42,
          roll = .32 * sin(b) + .19 * sin(a);
        function rotate([u, v, w]) {
          const X = u * cos(yaw) + w * sin(yaw),
            Z = w * cos(yaw) - u * sin(yaw);
          const Y = v * cos(pitch) - Z * sin(pitch);
          return [X * cos(roll) - Y * sin(roll), X * sin(roll) + Y * cos(roll), v * sin(pitch) + Z * cos(pitch)];
        }
        c.save();
        c.translate(x, y);
        c.scale(r / 100, r / 100);
        c.translate(0, -27 * charge * (1 - t));
        const halo = c.createRadialGradient(0, 0, 0, 0, 0, 98);
        halo.addColorStop(0, '#b2ffffaa');
        halo.addColorStop(.49, '#5542b977');
        halo.addColorStop(1, '#523cff00');
        c.fillStyle = halo;
        circle(c, 0, 0, 98, true);
        const shell = [];
        if (t < 1) facets.forEach((points, i) => {
          const p = points.map(rotate),
            center = mean(p);
          let n = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
          if (dot(n, center) < 0) n = n.map(v => -v);
          shell.push({
            p,
            center,
            n,
            i
          });
        });
        function layer(front) {
          for (const {
            p,
            center: [cx, cy],
            n,
            i
          } of shell) {
            if (n[2] > 0 !== front) continue;
            const waist = i % 3 === 1,
              light = .5 + .5 * dot(n, [-.68, -.62, .39]);
            const hue = 279 - 100 * light,
              shade = 24 + 46 * light;
            const dir = Math.atan2(cy, cx) + (i % 3 - 1) * .18;
            const reach = (55 + i % 4 * 6) * burst;
            c.save();
            c.translate(cx + cos(dir) * reach, cy + sin(dir) * reach - 48 * t + 100 * t * t - (t ? 27 * (1 - t) : 0));
            c.rotate((i % 2 ? -1 : 1) * t * (2 + i % 5));
            c.scale(1 - .94 * burst, 1 - .94 * burst);
            c.translate(-cx, -cy);
            path(c, p);
            const g = c.createLinearGradient(-28, -78, 28, 78);
            g.addColorStop(0, '#c3ffff');
            g.addColorStop(.48, 'hsl(' + hue + ' 85% ' + (front ? shade : shade * .53) + '%)');
            g.addColorStop(1, '#9c82ff');
            const opacity = Math.min(1, abs(n[2]) * 12) * (1 - t * t);
            c.globalAlpha = opacity * (front ? waist ? .23 + .23 * light : .72 : .85);
            c.fillStyle = g;
            c.fill();
            c.lineWidth = 1 + charge * 1.3;
            c.strokeStyle = '#d5ffff';
            c.globalAlpha = opacity * (front ? .59 : .24);
            c.stroke();
            if (charge > 0 && front) {
              c.clip();
              c.beginPath();
              c.moveTo(...p[0].slice(0, 2));
              c.lineTo(cx + 4, cy - 6);
              c.lineTo(cx - 3, cy + 2);
              c.lineTo(...p[2].slice(0, 2));
              c.strokeStyle = 'white';
              c.lineWidth = 1.35;
              c.globalAlpha = charge * opacity;
              c.stroke();
            }
            c.restore();
          }
        }
        layer(false);
        // The number falls from the elevated shell, rebounds once, then stays centered.
        const drop = t < .60 ? -27 * (1 - (t / .60) ** 2) : -6 * sin(Math.PI * (t - .60) / .40);
        c.save();
        c.translate(0, t ? drop : 0);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = 'bold ' + (51 + 26 * burst) + 'px Georgia';
        if (t === 1) rememberScoreSize(77);
        c.shadowColor = failed ? '#ff6464' : '#94ecff';
        c.shadowBlur = 6 + charge * 9;
        c.fillStyle = failed ? 'rgb(255 ' + (241 - 170 * red) + ' ' + (198 - 135 * red) + ')' : '#fff8dc';
        c.fillText(score, 0, 2, 97 + burst * 46);
        c.restore();
        layer(true);
        c.restore();
      }
      // Regular polygons in a 300-unit square. D100 keeps each pair on one row.
      function position(i, n) {
        if (n === 1) return [150, 150, 133];
        if (n === 2) return [i ? 222 : 78, 150, 65];
        if (n === 4) return [i % 2 ? 218 : 82, i < 2 ? 82 : 218, 60];
        const angle = tau * i / n - Math.PI / 2;
        const radius = n === 3 ? 84 : n === 5 ? 92 : 96;
        return [150 + radius * cos(angle), (n === 3 ? 168 : 150) + radius * sin(angle), n === 3 ? 60 : n === 5 ? 47 : 42];
      }
      let motion = [],
        endTime = 0;
      function prepareMotion(n) {
        const base = crystalMode ? 1640 : 990;
        const order = Array.from({
          length: n
        }, (_, i) => i);
        function shuffle() {
          for (let i = n - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
          }
          return order.slice();
        }
        const launches = shuffle(),
          landings = shuffle();
        const gap = Math.min(105, 320 / Math.max(1, n - 1));
        motion = launches.map((rank, i) => ({
          begin: rank ? gap * (rank + .28 * Math.random()) : 0,
          end: base + gap * 1.16 * (landings[i] + (n > 1 ? .28 * Math.random() : 0)),
          power: n === 1 ? 1 : .73 + .36 * Math.random(),
          turns: n === 1 ? 2 : 1 + Math.floor(Math.random() * 3),
          twist: n === 1 ? 1 : Math.random() < .5 ? -1 : 1,
          impact: n === 1 ? 680 : 620 + 115 * Math.random()
        }));
        endTime = Math.max(...motion.map(m => m.end));
      }
      function pose(i, ms) {
        const m = motion[i];
        if (ms <= m.begin) return [ia, ib, 0, null];
        const u = Math.min(1, (ms - m.begin) / (m.end - m.begin));
        if (crystalMode) {
          const time = u * 1640,
            left = Math.max(0, 1 - time / 890),
            spin = 1 - left * left;
          fracture = Math.max(0, (time - 1080) / 560);
          charge = fracture ? 0 : Math.max(0, (time - 890) / 190);
          return [ia * left + tau * spin, ib * left + m.twist * m.turns * tau * spin, 40 * m.power * sin(Math.PI * left), time < 650 ? Math.floor(time / 65) : null];
        }
        const time = u * 990,
          first = time < m.impact;
        const p = first ? time / m.impact : (time - m.impact) / (990 - m.impact);
        const h = (first ? 85 : 19) * 4 * p * (1 - p) * m.power;
        return [first ? ia * (1 - p) + (tau * m.turns + .44) * p : .44 * (1 - p), first ? ib * (1 - p) + (tau * m.twist - .28) * p : -.28 * (1 - p), h, null];
      }
      function render(idleA = 0, idleB = 0, elapsed = null) {
        const q = c.canvas.width / 300;
        c.setTransform(q, 0, 0, q, 0, 0);
        c.clearRect(0, 0, 300, 300);
        c.canvas.style.transform = '';
        // A single coin is not a pool, but its running total still needs a visible target.
        // Switch to the result badge after the first modifier lands instead of replaying the coin face.
        if (merged || sides === 2 && topScore !== value) {
          badge(150, 150, 107, topScore);
          return;
        }
        const list = pieces(),
          N = list.length;
        list.forEach((v, i) => {
          if (elapsed !== null) fracture = charge = 0;
          const [a, b, h, tick] = elapsed === null ? [idleA, idleB, 0, null] : pose(i, elapsed);
          const [x, cy, size] = position(i, N);
          if (N === 1) c.canvas.style.transform = 'translateY(' + -h / 4.5 + '%)';
          const y = N === 1 ? cy : cy - Math.min(cy - size - 3, size * .24) * h / 95;
          const r = size * (1 + h * .0008),
            part = !crystalMode && sides === 100 ? i % 2 + 1 : 0;
          if (elapsed !== null && elapsed <= motion[i].begin) v = sides === 100 ? part === 1 ? 7 : 3 : sides;
          if (crystalMode) {
            const face = tick == null ? grouped() || elapsed !== null ? v : topScore : 1 + (tick + i * 3) % sides;
            crystal(x, y, r * .86, a, b, face, i);
          } else if (sides === 2) {
            const flip = cos(a) < 0 ? 3 - v : v;
            badge(x, y, r * .85, flip, a, flip === 2);
          } else gem(part ? 10 : sides, v || 10, x, y, r, i % 2 ? -a : a, b, part ? part - 1 : i % 6, part);
        });
      }
      function init() {
        rolls = Array(actualCount).fill(sides === 100 ? 73 : sides);
        limit = (innerWidth < 600 ? 4 : 6) / (sides === 100 ? 2 : 1);
        $('dc').textContent = dc;
        root.querySelector('.target').hidden = dc == null;
        //$('note').textContent = [rule, sides === 100 ? '左十位 · 右个位，00 + 0 = 100' : sides === 2 ? '金日 1 · 银月 2' : crystalMode ? '命运水晶 · D' + sides : '', count > limit ? '展示前 ' + limit + ' 组，全部 ' + count + ' 组计分' : ''].filter(Boolean).join('　');
        // Reserve the same row for the hint and result before centering the scene.
        $('info').hidden = !grouped() && !$('note').textContent;
        $('info').classList.toggle('with-rule', Boolean(rule));
        mode = 'wait';
        failed = false;
        topScore = value = sides;
        if (!reduced) raf = requestAnimationFrame(idle);
        $('veil').className = 'waiting';
        //$('promptText').textContent = crystalMode ? '轻触水晶' : sides === 2 ? '点击硬币翻转' : '点击骰子投掷';
        $('action').textContent = crystalMode ? '旋转' : sides === 2 ? '翻转' : '投掷';
        $('action').focus({
          preventScroll: true
        });
        render();
      }
      function loop(now) {
        const elapsed = Math.max(0, now - start);
        if (elapsed >= endTime) {
          fracture = crystalMode ? 1 : 0;
          charge = 0;
          render();
          settle(run);
          return;
        }
        render(0, 0, elapsed);
        raf = requestAnimationFrame(loop);
      }
      const delay = t => new Promise(resolve => setTimeout(resolve, t));
      // Lift the visible face values into a common point before revealing the subtotal.
      async function fuse(token) {
        const list = pieces(), wheel = c.canvas.parentElement;
        const width = wheel.getBoundingClientRect().width;
        const selected = rule ? rolls.indexOf(value) : -1;
        const flights = [];
        const nodes = [];
        const stagger = 62;
        const contact = 560 + stagger * (list.length - 1);
        const ringStart = contact - 230;
        const stage = c.canvas.animate([{opacity: 1}, {opacity: .13, offset: .65}, {opacity: 0}], {
          duration: ringStart, fill: 'forwards'
        });
        list.forEach((v, i) => {
          const [x, y, radius] = position(i, list.length);
          const discarded = rule && selected !== (!crystalMode && sides === 100 ? Math.floor(i / 2) : i);
          const node = document.createElement('span');
          node.className = 'fly';
          // A single D100 is rendered as tens and ones. Multiple D100s are
          // independent rolls and must keep their actual values (e.g. 28,
          // not 280 for the first roll).
          node.textContent = !crystalMode && sides === 100 && i % 2 === 0 ? String(v) + '0' : String(v);
          const size = Math.min(42, Math.max(19, width * radius / 900));
          node.style.cssText = 'left:50%;top:50%;line-height:1;font-size:' + size + 'px;white-space:nowrap';
          wheel.append(node);
          nodes.push(node);
          const dx = (x - 150) * width / 500, dy = (y - 150) * width / 500;
          const at = (u, v, k) => 'translate(-50%,-50%) translate(' + u + 'px,' + v + 'px) scale(' + k + ')';
          // Keep the glyph growing through contact. Only rejected rolls shrink.
          const growth = Math.min(1.82, Math.max(1.35, width * .123 / size));
          const frames = discarded ? [
            {transform: at(dx,dy,.85), opacity: .8},
            {transform: at(dx*1.1,dy*1.1,.4),opacity: 0}
          ] : [
            {transform: at(dx,dy,.76),opacity: 0},
            {transform: at(dx,dy-6,1),opacity: 1,offset: .22},
            {transform: at(dx*.65-dy*.24,dy*.65+dx*.24-8,1.18),opacity: 1,offset: .55},
            {transform: at(dx*.21-dy*.1,dy*.21+dx*.1,growth*.92),opacity: .94,offset: .80},
            {transform: at(0,0,growth),opacity: 0, textShadow:'0 0 18px #fff5ce'}
          ];
          const flight = node.animate(frames, {duration: discarded ? 300 : 560, delay: i*stagger,
            easing: 'cubic-bezier(.30,.06,.62,1)', fill: 'both'});
          flights.push(flight.finished.catch(() => {}));
        });
        // Bridge successive arrivals with a single soft central glow.
        const light = document.createElement('span');
        light.className = 'fly';
        light.style.cssText = 'left:50%;top:50%;width:35%;aspect-ratio:1;transform:translate(-50%,-50%);background:radial-gradient(circle,#fff9dc 0%,#ffdc8999 22%,transparent 69%)';
        wheel.append(light);
        nodes.push(light);
        const glow = light.animate([
          {opacity:0, transform:'translate(-50%,-50%) scale(.2)'},
          {opacity:.75,transform:'translate(-50%,-50%) scale(.78)',offset:.48},
          {opacity:1,transform:'translate(-50%,-50%) scale(1.1)'}
        ],{delay:260,duration:contact-260,fill:'both'});
        flights.push(glow.finished.catch(() => {}));
        // Reveal the actual rim behind the incoming digits, without giving away the sum.
        await stage.finished.catch(() => {});
        if (token !== run) return;
        stage.cancel();
        merged = true;
        c.clearRect(0, 0, 300, 300);
        badge(150, 150, 107, '');
        const rim = c.canvas.animate([
          {opacity:0, scale:.62, filter:'brightness(1.15)'},
          {opacity:.85, scale:.86, filter:'brightness(1.85)'}
        ], {duration: contact - ringStart, easing:'ease-out', fill:'forwards'});
        await Promise.all(flights);
        nodes.forEach(n => n.remove());
        rim.cancel();
        if (token !== run) return;
        render();
        c.canvas.animate([
          {opacity:.85,scale:.86,filter:'brightness(1.85)'},
          {opacity:1,scale:1.06,filter:'brightness(1.18)',offset:.58},
          {opacity:1,scale:1,filter:'brightness(1)'}
        ], 310);
        await delay(370);
      }
      async function settle(token) {
        await delay(grouped() ? 650 : 350);
        if (token !== run) return;
        if (grouped()) {
          await fuse(token);
          if (token !== run) return;
        }
        for (const [id, add, side] of additions.map(({
          delta
        }, i) => ['add' + i, delta, i % 2 ? 1 : -1])) {
          if (token !== run) return;
          const el = $(id),
            from = el.querySelector('b').getBoundingClientRect(),
            wheel = $('die').parentElement,
            r = wheel.getBoundingClientRect(),
            x = from.left + from.width / 2 - r.left - r.width / 2,
            y = from.top + from.height / 2 - r.top - r.height / 2;
          let f = document.createElement('span');
          f.className = 'fly';
          f.textContent = signed(add);
          const canvasPx = c.canvas.getBoundingClientRect().height / c.canvas.height;
          // Badges and a single coin do not always pass through the canvas score-size tracker.
          const targetPx = (scoreEm || 91) * canvasPx;
          c.font = 'bold ' + targetPx + 'px Georgia';
          const finalText = String(topScore + add), addText = signed(add);
          const targetX = (c.measureText(finalText).width - c.measureText(addText).width) / 2;
          const sourcePx = parseFloat(getComputedStyle(el.querySelector('b')).fontSize);
          const initial = Math.min(.84, sourcePx / targetPx);
          f.style.cssText = 'left:50%;top:50%;z-index:8;line-height:1;white-space:nowrap;font:bold ' + targetPx + 'px Georgia';
          wheel.append(f);
          el.className = 'spent';
          const at = (a, b, s) => 'translate(-50%,-50%) translate(' + a + 'px,' + b + 'px) scale(' + s + ')';
          const finalAt = (a, b, scale) => 'translate(-50%,-50%) translate(' + (a + targetX) + 'px,' + b + 'px) scale(' + scale + ')';
          let fly = f.animate([{
            transform: at(x, y, initial), opacity: 1
          }, {
            transform: at(x + side * r.width * .16, y * .48, initial + (1 - initial) * .52),
            offset: .45
          }, {
            transform: finalAt(0, 0, 1), opacity: 1, offset: .82
          }, {
            transform: finalAt(0, 0, 1), opacity: 0
          }], {
            duration: 570,
            easing: 'cubic-bezier(.25,.05,.55,1)',
            fill: 'forwards'
          });
          await fly.finished.catch(() => {});
          f.remove();
          if (token !== run) return;
          topScore += add;
          render();
          $('die').animate([{
            transform: 'scale(1.065)',
            filter: 'brightness(1.4)'
          }, {
            transform: 'scale(1)',
            filter: 'brightness(1)'
          }], 230);
          await delay(280);
        }
        if (token === run) finish();
      }
      function finish() {
        run++;
        cancelAnimationFrame(raf);
        c.canvas.getAnimations().forEach(animation => animation.cancel());
        root.querySelectorAll('.fly').forEach(e => {e.getAnimations().forEach(a => a.cancel());e.remove();});
        mode = 'done';
        if (crystalMode) {
          fracture = 1;
          charge = 0;
        }
        merged = grouped();
        $('note').textContent = rule ? rolls.join(' / ') + '　' + rule + ' → ' + value : '';
        $('details').hidden = !merged;
        $('breakdown').textContent = rolls.map(v => !crystalMode && sides === 100 ? pair(v)[0] + '0 / ' + pair(v)[1] + ' → ' + v : String(v)).join('　·　') + '　｜　合计 ' + value + ' ' + additions.map(a => signed(a.delta)).join(' ') + ' = ' + (value + bonus);
        $('details').querySelector('summary').textContent = '明细';
        topScore = value + bonus;
        failed = dc != null && topScore < dc;
        red = reduced ? 1 : 0;
        render();
        if (failed && !reduced) tint();
        additions.forEach((_, i) => $('add' + i).className = 'spent');
        $('veil').className = failed ? 'done fail' : 'done';
        $('promptText').textContent = dc == null ? '' : failed ? '检定失败' : '检定成功';
        $('action').textContent = '继续';
      }
      function act() {
        if (mode === 'wait') {
          cancelAnimationFrame(raf);
          mode = 'roll';
          run++;
          $('veil').className = '';
          rolls = Array.from({
            length: actualCount
          }, () => 1 + Math.floor(Math.random() * sides));

          topScore = value = rule ? advantage === 'advantage' ? Math.max(...rolls) : Math.min(...rolls) : rolls.reduce((s, v) => s + v, 0);
          $('hit').disabled = true;
          $('promptText').textContent = '';
          $('action').textContent = '跳过动画';
          prepareMotion(pieces().length);
          start = performance.now();
          if (reduced) finish();else raf = requestAnimationFrame(loop);
        } else if (mode === 'roll') finish();else if (mode === 'done') {
          mode = 'closed';
          cancelAnimationFrame(raf);
          dialog.close();
          host.remove();
          resolve(rule ? [advantage === 'advantage' ? Math.max(...rolls) : Math.min(...rolls)] : rolls);
        }
      }
      $('hit').onclick = $('action').onclick = act;
      init();
    } catch (error) {
      host.remove();
      reject(error);
    }
  });
}
