/* ARISE's source-audited selection and anchored editing on an illustrative path.
 * Source: VRController.cs + MagnifiedTrajectoryMap.cs (ARISE_AR_APP), and
 * SuperInference/utils/trajectory_interpolator.py. No robot/network interface.
 * Position uses the image plane; orientation is a full 3-axis quaternion pose.
 * Playback timing and gripper geometry are illustrative, not measurements.
 */
(function (global) {
  'use strict';

  const R = global.ARISE3D || (typeof module !== 'undefined' && module.exports ? require('./orientation-3d.js') : null);
  if (!R) throw new Error('Load orientation-3d.js before trajectory-demo.js.');

  const COUNT = 16;
  const DEFAULT_MAP_SCALE = 3;
  const BOUNDS = { left: 48, right: 912, top: 68, bottom: 350 };
  const modes = {
    direct: { label: 'Fingertip contact', hint: 'Select a future waypoint directly, then drag it.' },
    endpoint: { label: 'Automatic endpoint', hint: 'The final waypoint is selected. Drag anywhere in the view.' },
    map: { label: 'Magnified map', hint: 'Drag a waypoint to edit; drag empty space to move the map.' }
  };
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const orientation = p => p.orientation || R.axisAngle('z', p.angle || 0);
  const copy = poses => poses.map(p => ({ ...p, orientation: [...orientation(p)] }));
  const changed = (a, b) => a.some((p, i) => Math.hypot(p.x-b[i].x,p.y-b[i].y)>1e-7 || R.angleBetween(orientation(p),orientation(b[i]))>1e-7);
  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));

  // (x,y) is the grip point or hand pinch contact. All gripper vertices rotate
  // in 3D before projection; angle is only the legacy rotary-handle coordinate.
  function gripperSVG(p={}) {
    return R.gripperSVG({...p,orientation:orientation(p)});
  }

  function handSVG({x=0,y=0,scale=1,pinching=false,opacity=1}={}) {
    const index = pinching ? 'M21 27L3 8Q-5 4-2-1Q1-6 8-1L31 15' : 'M21 27L2 2Q-4-5 0-9Q5-13 10-6L33 16';
    const thumb = pinching ? 'M22 38L7 14Q-2 7 1 3Q5-2 11 3L31 22' : 'M22 38L3 25Q-5 22-4 17Q-3 11 5 14L31 23';
    return `<g class="arise-hand" data-pinching="${pinching}" transform="translate(${x} ${y}) scale(${scale})" opacity="${opacity}" pointer-events="none" stroke="#292B28" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
      <path d="M22 25L26 13Q28 8 32 10L36 18Q36 11 40 12L46 22Q47 16 51 19L57 34Q60 46 49 57L42 62L25 49Z" fill="#fffaf1"/>
      <path d="${index}" fill="#fffaf1"/><path d="${thumb}" fill="#fffaf1"/>
      <path d="M31 27L37 34M39 23L44 31M47 26L51 34M31 46Q39 42 45 45M25 49L42 62" fill="none" stroke="#98958b"/>
      ${pinching?'<circle cx="0" cy="1" r="3.4" fill="#B45B45" stroke="#fffaf1" stroke-width="1"/>':''}
    </g>`;
  }

  function futureGripperIndices(length, anchor) {
    const indices=[];
    for(let i=length-1;i>=anchor;i-=4) indices.push(i);
    return indices;
  }

  function weights(length, anchor, selected, decay = 2) {
    if (!Number.isInteger(length) || length < 2 || !Number.isInteger(anchor) ||
        !Number.isInteger(selected) || anchor < 0 || selected <= anchor || selected >= length || !(decay > 0)) {
      throw new RangeError('Choose a future waypoint after the fixed execution anchor.');
    }
    return Array.from({ length }, (_, i) => {
      if (i <= anchor) return 0;
      if (i === selected) return 1;
      if (i < selected) return 1 - Math.exp(-decay * (i - anchor) / (selected - anchor));
      return Math.exp(-decay * (i - selected) / (length - 1 - selected));
    });
  }

  function applyOffset(poses, anchor, selected, delta) {
    const w = weights(poses.length, anchor, selected);
    const dx = delta.x || 0, dy = delta.y || 0, da = delta.angle || 0;
    if (![dx, dy, da].every(Number.isFinite)) throw new TypeError('Offsets must be finite.');
    const rotation = delta.rotation ? R.normalize(delta.rotation) : R.axisAngle(delta.axis || 'z', da);
    return poses.map((p, i) => {
      if (!w[i]) return {...p,orientation:[...orientation(p)]};
      return {...p,x:p.x+w[i]*dx,y:p.y+w[i]*dy,angle:p.angle+w[i]*da,
        orientation:R.multiply(R.slerp(R.identity(),rotation,w[i]),orientation(p))};
    });
  }

  function limitOffset(poses, anchor, selected, dx, dy) {
    const w = weights(poses.length, anchor, selected);
    let lx = -Infinity, hx = Infinity, ly = -Infinity, hy = Infinity;
    poses.forEach((p, i) => {
      if (!w[i]) return;
      lx = Math.max(lx, (BOUNDS.left - p.x) / w[i]);
      hx = Math.min(hx, (BOUNDS.right - p.x) / w[i]);
      ly = Math.max(ly, (BOUNDS.top - p.y) / w[i]);
      hy = Math.min(hy, (BOUNDS.bottom - p.y) / w[i]);
    });
    // Clamp one shared offset; never clip waypoints independently.
    return { x: clamp(dx, lx, hx), y: clamp(dy, ly, hy), angle: 0 };
  }

  function originalPlan() {
    return Array.from({ length: COUNT }, (_, i) => {
      const t = i / (COUNT - 1);
      const angle=-.8+.35*Math.cos(t*Math.PI);
      return { x: 80 + 800 * t, y: 260 - 72 * Math.sin(t * Math.PI) + 24 * Math.sin(t * Math.PI * 2), angle,orientation:R.axisAngle('z',angle) };
    });
  }

  function spline(points) {
    if (!points.length) return '';
    let path = `M${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)];
      path += `C${(b.x + (c.x - a.x) / 6).toFixed(2)} ${(b.y + (c.y - a.y) / 6).toFixed(2)} ${(c.x - (d.x - b.x) / 6).toFixed(2)} ${(c.y - (d.y - b.y) / 6).toFixed(2)} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`;
    }
    return path;
  }

  let serial = 0;
  const instances = new WeakMap();

  function mountTrajectoryDemo(container, options = {}) {
    if (!container || !container.ownerDocument) throw new TypeError('A container element is required.');
    if (instances.has(container)) instances.get(container).destroy();
    const doc = container.ownerDocument, win = doc.defaultView;
    const uid = `td-${++serial}`;
    const abort = new win.AbortController();
    const base = originalPlan();
    let poses = copy(base), anchor = 3, selected = 8, cursor = 3;
    let mode = modes[options.initialMode] ? options.initialMode : 'direct';
    let operation = 'position', rotationAxis = 'z', phase = 'paused', hover = -1, drag = null;
    let history = [], frameRequest = 0, lastTime = 0, destroyed = false;
    let mapCenter = { ...poses[selected] };
    let mapScale = DEFAULT_MAP_SCALE, futureGrippers = true, hand = null;
    if (mode === 'endpoint') selected = COUNT - 1;

    container.classList.add('trajectory-demo');
    container.innerHTML = `
      <div class="td-controls">
        <div class="td-choice-group">
          <span class="td-control-label" id="${uid}-mode-label">Select a waypoint</span>
          <div class="td-modes" role="group" aria-labelledby="${uid}-mode-label">
            <button type="button" data-mode="direct" aria-pressed="false"><span class="td-mode-number" aria-hidden="true">01</span>Fingertip contact</button>
            <button type="button" data-mode="endpoint" aria-pressed="false"><span class="td-mode-number" aria-hidden="true">02</span>Automatic endpoint</button>
            <button type="button" data-mode="map" aria-pressed="false"><span class="td-mode-number" aria-hidden="true">03</span>Magnified map</button>
          </div>
        </div>
        <div class="td-choice-group td-edit-choice">
          <span class="td-control-label" id="${uid}-edit-label">Edit its pose</span>
          <div class="td-operations" role="group" aria-labelledby="${uid}-edit-label">
            <button type="button" data-operation="position" aria-pressed="true">Position</button>
            <button type="button" data-operation="orientation" aria-pressed="false">Orientation</button>
          </div>
        </div>
      </div>
      <div class="td-axis-controls" hidden><span>Rotate around</span><div class="td-rotation-axes" role="group" aria-label="3D rotation axis"><button type="button" data-axis="x" aria-pressed="false">X</button><button type="button" data-axis="y" aria-pressed="false">Y</button><button type="button" data-axis="z" aria-pressed="true">Z</button></div><span class="td-axis-hint">Drag the handle or use arrow keys</span></div>
      <div class="td-display-options"><label><input type="checkbox" data-future-grippers checked> Future grippers</label><span>Every fourth waypoint · half-size preview</span></div>
      <div class="td-stage">
        <div class="td-stage-bar">
          <div class="td-state"><span class="td-state-dot" aria-hidden="true"></span><span data-state-label>Execution paused</span></div>
          <span class="td-stage-context">Original proposal + your correction</span>
        </div>
        <div class="td-views">
          <div class="td-view td-main-view">
            <svg class="td-canvas" data-view="main" viewBox="0 0 960 420" role="group" tabindex="0" aria-label="Trajectory editor" aria-describedby="${uid}-hint ${uid}-keys"></svg>
          </div>
          <div class="td-view td-map-view" hidden>
            <div class="td-map-toolbar"><strong>Magnified map</strong><label class="td-map-scale-label">Zoom <select data-map-scale aria-label="Map magnification"><option value="2">2×</option><option value="3" selected>3×</option><option value="4">4×</option><option value="5">5×</option></select></label><div class="td-map-pan" aria-label="Waypoint focus"><button type="button" data-action="map-prev" aria-label="View previous waypoint">‹</button><span data-map-label></span><button type="button" data-action="map-next" aria-label="View next waypoint">›</button></div></div>
            <svg class="td-canvas" data-view="map" viewBox="0 0 960 420" role="group" tabindex="0" aria-label="Three-times magnified trajectory map" aria-describedby="${uid}-hint ${uid}-keys"></svg>
            <div class="td-map-nav" role="group" aria-label="Pan magnified map"><span>Pan view</span><button type="button" data-pan="left" aria-label="Pan view left">←</button><button type="button" data-pan="up" aria-label="Pan view up">↑</button><button type="button" data-pan="down" aria-label="Pan view down">↓</button><button type="button" data-pan="right" aria-label="Pan view right">→</button><button type="button" data-action="map-center">Recenter</button></div>
          </div>
        </div>
        <div class="td-legend" aria-label="Trajectory legend"><span><i class="td-key-original"></i>Original proposal</span><span><i class="td-key-edited"></i>Edited trajectory</span><span><i class="td-key-prefix"></i>Executed prefix</span><span><i class="td-key-selected"></i>Selected waypoint</span></div>
      </div>
      <div class="td-edit-row">
        <label class="td-point-label">Waypoint <select aria-label="Selected waypoint" data-point-select></select></label>
        <p class="td-hint" id="${uid}-hint"></p>
        <div class="td-utility"><button type="button" data-action="undo" disabled>Undo</button><button type="button" data-action="reset">Reset</button></div>
      </div>
      <div class="td-action-row">
        <div class="td-workflow" aria-label="Intervention stages"><span data-step="preview">Preview</span><span aria-hidden="true">→</span><span data-step="paused">Pause &amp; edit</span><span aria-hidden="true">→</span><span data-step="executing">Resume</span></div>
        <div class="td-play-actions"><button type="button" class="td-play-start" data-action="play-start">Play from start</button><button type="button" class="td-primary" data-action="primary">Confirm &amp; resume <span aria-hidden="true">→</span></button></div>
      </div>
      <div class="td-footnotes"><span>Illustrative path · 3D orientation · no robot connection</span><details><summary>Keyboard controls</summary><p id="${uid}-keys">Choose a waypoint with the menu or [ / ]. Focus the drawing and use arrow keys to move it, or rotate around the selected X, Y or Z axis in Orientation mode. Hold Shift for a larger change. In the map, Alt + arrow keys pan the view; Home recenters it. Space pauses or resumes. Escape cancels a drag. Ctrl/⌘ + Z undoes an edit.</p></details></div>
      <p class="td-sr-only" role="status" aria-live="polite" aria-atomic="true" data-announcement></p>`;

    const $ = selector => container.querySelector(selector);
    const $$ = selector => [...container.querySelectorAll(selector)];
    const mainSvg = $('[data-view="main"]'), mapSvg = $('[data-view="map"]');
    const select = $('[data-point-select]');
    const listen = (element, event, callback) => element.addEventListener(event, callback, { signal: abort.signal });
    const announce = text => { $('[data-announcement]').textContent = text; };
    const editable = () => phase === 'paused';
    const pointInMap = p => ({ ...p, x: 480 + (p.x - mapCenter.x) * mapScale, y: 220 + (p.y - mapCenter.y) * mapScale });
    const viewPoses = kind => kind === 'map' ? poses.map(pointInMap) : poses;
    const pos = (p, kind) => kind === 'map' ? pointInMap(p) : p;
    // Keep labels and pose glyphs readable when the entire plan fits a phone.
    // World positions and pointer conversion always keep the same coordinates.
    const glyphScale = svg => clamp(.75 / Math.min(svg.clientWidth / 960, svg.clientHeight / 420), 1, 2.8);
    const rotationHandle = (p, svg) => {
      const scale = glyphScale(svg), c = Math.cos(p.angle), s = Math.sin(p.angle);
      let radius = 62 * scale;
      if (c > 0) radius = Math.min(radius, (960 - 18 * scale - p.x) / c);
      if (c < 0) radius = Math.min(radius, (18 * scale - p.x) / c);
      if (s > 0) radius = Math.min(radius, (420 - 18 * scale - p.y) / s);
      if (s < 0) radius = Math.min(radius, (18 * scale - p.y) / s);
      radius = Math.max(22, radius);
      return { x: p.x + radius * c, y: p.y + radius * s, radius };
    };

    function svgCoordinates(svg, event) {
      const point = new win.DOMPoint(event.clientX, event.clientY);
      return point.matrixTransform(svg.getScreenCTM().inverse());
    }

    function nearest(point, kind) {
      let found = -1, distance = 28 * glyphScale(kind === 'map' ? mapSvg : mainSvg);
      viewPoses(kind).forEach((p, i) => {
        if (i <= anchor) return;
        const d = Math.hypot(point.x - p.x, point.y - p.y);
        if (d < distance) { distance = d; found = i; }
      });
      return found;
    }

    function axes(p, selectedPoint = false, scale = 1) {
      const length = selectedPoint ? 32 : 19;
      const q=orientation(p),extent={left:0,right:0,top:0,bottom:0};
      // Shrink only the triad near a viewport edge. Its origin stays attached to
      // the waypoint, so world coordinates and pointer mappings never change.
      for(let i=0;i<3;i++){
        const vector=[0,0,0];vector[i]=length;
        const tip=R.project(R.rotateVector(q,vector)),n=Math.hypot(...tip);
        const extra=selectedPoint&&n?9/n:0,pad=selectedPoint?7:4;
        const x=tip[0]*(1+extra),y=tip[1]*(1+extra);
        extent.left=Math.max(extent.left,-x+pad);extent.right=Math.max(extent.right,x+pad);
        extent.top=Math.max(extent.top,-y+pad);extent.bottom=Math.max(extent.bottom,y+pad);
      }
      const safeScale=Math.max(.1,Math.min(scale,
        (p.x-6)/extent.left,(960-p.x-6)/extent.right,
        (p.y-6)/extent.top,(420-p.y-6)/extent.bottom));
      return R.axesSVG({...p,orientation:q,length,scale:safeScale,labels:selectedPoint});
    }

    function gripper(p, ghost = false, scale = 1) {
      return gripperSVG({...p,scale:scale*.72,ghost,opacity:ghost?.32:1});
    }

    function renderHand(svg, kind) {
      svg.querySelector('[data-hand-overlay]')?.remove();
      const visible = hand && hand.kind === kind && editable();
      svg.classList.toggle('td-hand-visible', !!visible);
      if (!visible) return;
      const matrix=svg.getScreenCTM(), screenScale=Math.hypot(matrix.a,matrix.b);
      svg.insertAdjacentHTML('beforeend',`<g data-hand-overlay aria-hidden="true">${handSVG({x:hand.x,y:hand.y,scale:.78/screenScale,pinching:drag?.type==='edit'})}</g>`);
    }

    function showHand(event, svg, kind) {
      const p=svgCoordinates(svg,event);
      hand={x:p.x,y:p.y,kind,pointerType:event.pointerType};
      renderHand(svg,kind);
      return p;
    }

    function renderSvg(svg, kind) {
      const current = viewPoses(kind), original = base.map(p => pos(p, kind));
      const active = current[selected], a = current[anchor], pattern = `${uid}-${kind}-grid`;
      const scale = glyphScale(svg);
      svg.style.setProperty('--td-svg-scale', scale);
      const meaningfulEdit = changed(base, poses);
      let content = `<title>${kind === 'map' ? 'Magnified trajectory map' : 'Policy trajectory preview'}</title><desc>Sixteen illustrative waypoints. The executed prefix and anchor cannot be edited. Original proposal is dashed olive, the edited suffix is clay.</desc>
        <defs><pattern id="${pattern}" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0V48" fill="none" stroke="#e8e8df" stroke-width="1"/></pattern></defs>
        <rect width="960" height="420" fill="url(#${pattern})"/>
        <path class="td-path-original" d="${spline(original)}"/>`;
      if (meaningfulEdit) current.forEach((p, i) => {
        if (i > anchor && Math.hypot(p.x - original[i].x, p.y - original[i].y) > 2) content += `<path class="td-offset" d="M${original[i].x} ${original[i].y}L${p.x} ${p.y}"/>`;
      });
      // Calculate the prefix spline independently, so future edits cannot bend
      // its final segment by changing a Catmull–Rom tangent at the anchor.
      content += `<path class="td-path-edited" d="${spline(current.slice(anchor))}"/><path class="td-path-prefix" d="${spline(current.slice(0, anchor + 1))}"/>`;
      if (futureGrippers) futureGripperIndices(COUNT,anchor).forEach(i=>{
        content+=`<g data-future-gripper="${i}">${gripperSVG({...current[i],scale:scale*.72*.5,opacity:.5})}</g>`;
      });
      original.forEach((p, i) => { if (i > anchor && meaningfulEdit) content += `<circle cx="${p.x}" cy="${p.y}" r="${4.5 * scale}" class="td-original-node"/>`; });
      current.forEach((p, i) => {
        if (i > anchor && (operation === 'orientation' || i % 4 === 0) && i !== selected) content += axes(p, false, scale);
        content += `<circle data-waypoint="${i}" cx="${p.x}" cy="${p.y}" r="${(i <= anchor ? 5.5 : 7) * scale}" class="td-node ${i <= anchor ? 'td-node-fixed' : 'td-node-future'}${hover === i ? ' td-node-hover' : ''}"/>`;
      });
      if (editable()) {
        content += `<circle cx="${a.x}" cy="${a.y}" r="${12 * scale}" class="td-anchor-ring"/>`;
        if (kind === 'main') content += `<text x="${clamp(a.x, 80 * scale, 960 - 80 * scale)}" y="${Math.min(400, a.y + 44 * scale)}" text-anchor="middle" class="td-svg-label td-anchor-label">Fixed anchor</text>`;
        if (operation === 'orientation' && R.angleBetween(orientation(poses[selected]),orientation(base[selected])) > .01) content += gripper({ ...active, orientation:base[selected].orientation }, true, scale);
        content += gripper(active, false, scale) + axes(active, true, scale);
        content += `<circle cx="${active.x}" cy="${active.y}" r="${17 * scale}" class="td-selection-halo"/><circle data-waypoint="${selected}" cx="${active.x}" cy="${active.y}" r="${8 * scale}" class="td-selected-node"/>`;
        if (operation === 'orientation') {
          const handle = rotationHandle(active, svg);
          content += `<circle cx="${active.x}" cy="${active.y}" r="${handle.radius}" class="td-rotation-guide"/><path d="M${active.x} ${active.y}L${handle.x} ${handle.y}" class="td-rotation-arm"/><circle data-rotation-handle="true" cx="${handle.x}" cy="${handle.y}" r="${11 * scale}" class="td-rotation-handle" style="fill:${R.axisColors[rotationAxis]}"/><text x="${clamp(active.x, 90 * scale, 960 - 90 * scale)}" y="${Math.min(400, active.y + 94 * scale)}" text-anchor="middle" class="td-svg-label">Rotate around ${rotationAxis.toUpperCase()}</text>`;
        } else if (kind === 'main' && mode !== 'map') {
          content += `<text x="${clamp(active.x, 130 * scale, 960 - 130 * scale)}" y="${Math.max(30 * scale, active.y - 100 * scale)}" text-anchor="middle" class="td-svg-selected-label">${mode === 'endpoint' ? 'Endpoint selected' : 'Drag this waypoint'}</text>`;
        }
      }
      if (!editable()) {
        const left = Math.min(COUNT - 2, Math.floor(cursor)), t = cursor - left;
        const moving = { x: current[left].x + t * (current[left + 1].x - current[left].x), y: current[left].y + t * (current[left + 1].y - current[left].y), orientation:R.slerp(orientation(current[left]),orientation(current[left+1]),t) };
        content += `<circle cx="${moving.x}" cy="${moving.y}" r="${20 * scale}" class="td-playhead-halo"/>${gripper(moving, false, scale)}<circle cx="${moving.x}" cy="${moving.y}" r="${7 * scale}" class="td-playhead"/>`;
      }
      svg.innerHTML = content;
      svg.classList.toggle('td-can-edit', editable());
      svg.setAttribute('aria-label', `${kind === 'map' ? `${mapScale}-times magnified map. Drag blank space or use Alt and arrows to pan.` : 'Trajectory editor'}. ${editable() ? `Waypoint ${selected + 1} selected. ${operation === 'position' ? 'Arrow keys move it.' : 'Arrow keys rotate it.'}` : 'Execution in progress; press Space to pause.'}`);
      renderHand(svg,kind);
    }

    function render() {
      if (destroyed) return;
      container.dataset.mode = mode;
      container.dataset.phase = phase;
      container.dataset.operation = operation;
      $$('.td-modes button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
      $$('.td-operations button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.operation === operation)));
      $('.td-axis-controls').hidden=operation!=='orientation';
      $$('.td-rotation-axes button').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.axis===rotationAxis));b.disabled=!editable()||!!drag;});
      $('.td-map-view').hidden = mode !== 'map';
      $('.td-views').classList.toggle('td-has-map', mode === 'map');
      $('[data-map-label]').textContent = `Point ${selected + 1}`;
      $('[data-action="map-prev"]').disabled = !!drag || selected <= anchor + 1 || !editable();
      $('[data-action="map-next"]').disabled = !!drag || selected === COUNT - 1 || !editable();
      $('[data-map-scale]').disabled=!!drag;
      $('[data-map-scale]').value=String(mapScale);
      $$('[data-pan], [data-action="map-center"]').forEach(b=>b.disabled=!!drag);
      select.innerHTML = poses.map((_, i) => `<option value="${i}"${i <= anchor ? ' disabled' : ''}${i === selected ? ' selected' : ''}>${i + 1}${i <= anchor ? ' · fixed' : i === COUNT - 1 ? ' · endpoint' : ''}</option>`).join('');
      select.disabled = mode === 'endpoint' || !editable() || !!drag;
      $('[data-action="undo"]').disabled = !history.length || !editable() || !!drag;
      $('[data-action="play-start"]').disabled = !editable() || !!drag;
      const stateText = phase === 'paused' ? 'Execution paused' : phase === 'complete' ? 'Suffix complete · ready to replan' : phase === 'preview' ? 'Previewing execution' : 'Executing edited suffix';
      $('[data-state-label]').textContent = stateText;
      $('[data-action="primary"]').innerHTML = phase === 'paused' ? 'Confirm &amp; resume <span aria-hidden="true">→</span>' : phase === 'complete' ? 'Replay proposal <span aria-hidden="true">↻</span>' : 'Pause &amp; edit <span aria-hidden="true">Ⅱ</span>';
      const activeStep = phase === 'complete' ? 'executing' : phase;
      $$('[data-step]').forEach(el => el.classList.toggle('td-current-step', el.dataset.step === activeStep));
      let hint = modes[mode].hint;
      if (operation === 'orientation') hint = mode === 'endpoint' ? 'Drag left or right anywhere to turn the endpoint.' : mode === 'map' ? 'Drag a rotation handle to turn a pose; drag empty space to pan.' : 'Select a waypoint, then drag its rotation handle.';
      if (operation === 'orientation') hint += ` Rotating around ${rotationAxis.toUpperCase()}.`;
      if (!editable()) hint = phase === 'complete' ? 'The corrected suffix has finished. Replay or reset to explore another edit.' : 'Pause to keep the current anchor fixed and edit future waypoints.';
      $('[id="' + uid + '-hint"]').textContent = hint;
      renderSvg(mainSvg, 'main');
      if (mode === 'map') renderSvg(mapSvg, 'map');
    }

    function remember(snapshot) {
      history.push(snapshot);
      if (history.length > 40) history.shift();
    }

    function setSelected(index, moveMap = true) {
      selected = mode === 'endpoint' ? COUNT - 1 : clamp(index, anchor + 1, COUNT - 1);
      if (moveMap && mode === 'map') mapCenter = { ...poses[selected] };
      render();
      announce(`Waypoint ${selected + 1} selected. The anchor and executed prefix stay fixed.`);
    }

    function stopAnimation() {
      if (frameRequest) win.cancelAnimationFrame(frameRequest);
      frameRequest = 0;
      lastTime = 0;
    }

    function cancelDrag() {
      if (!drag) return;
      poses = drag.before;
      if(drag.type==='pan') mapCenter={...drag.mapCenter};
      const target = drag.svg, pointerId = drag.pointerId;
      drag = null;
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      render();
      announce('Drag cancelled. Previous state restored.');
    }

    function pause() {
      stopAnimation();
      anchor = Math.min(COUNT - 2, Math.floor(cursor));
      cursor = anchor;
      phase = 'paused';
      history = [];
      selected = mode === 'endpoint' ? COUNT - 1 : Math.max(selected, anchor + 1);
      mapCenter = { ...poses[selected] };
      render();
      announce(`Execution paused at waypoint ${anchor + 1}. Edit a future waypoint, then confirm to resume.`);
    }

    function tick(time) {
      if (destroyed || editable() || phase === 'complete') return;
      if (lastTime) cursor = Math.min(COUNT - 1, cursor + Math.min(time - lastTime, 100) / 470);
      lastTime = time;
      anchor = Math.min(COUNT - 2, Math.floor(cursor));
      if (cursor >= COUNT - 1) {
        phase = 'complete';
        stopAnimation();
        render();
        announce('The corrected suffix is complete. In ARISE, normal policy inference resumes here.');
        return;
      }
      renderSvg(mainSvg, 'main');
      if (mode === 'map') renderSvg(mapSvg, 'map');
      frameRequest = win.requestAnimationFrame(tick);
    }

    function startRun(fromStart = false) {
      cancelDrag();
      stopAnimation();
      if (fromStart) { cursor = 0; anchor = 0; }
      else cursor = anchor;
      phase = fromStart ? 'preview' : 'executing';
      history = [];
      render();
      announce(fromStart ? 'Playing the plan from the start. Pause to edit a future waypoint.' : 'Correction confirmed. Executing the edited suffix.');
      frameRequest = win.requestAnimationFrame(tick);
    }

    function primary() {
      if (editable()) startRun();
      else if (phase === 'complete') startRun(true);
      else pause();
    }

    function reset() {
      cancelDrag(); stopAnimation();
      poses = copy(base); anchor = 3; cursor = 3;
      selected = mode === 'endpoint' ? COUNT - 1 : 8;
      mapCenter = { ...poses[selected] }; mapScale=DEFAULT_MAP_SCALE; hand=null;
      history = []; hover = -1; phase = 'paused';
      render();
      announce('Original proposal restored. Execution paused at waypoint 4.');
    }

    function undo() {
      if (!editable() || !history.length || drag) return;
      poses = history.pop();
      render();
      announce('Last pose edit undone.');
    }

    function beginDrag(event, svg, kind) {
      if (event.button !== 0 || !editable() || drag || (mode === 'map' && kind !== 'map')) return;
      const pointer = showHand(event,svg,kind);
      let point = mode === 'endpoint' ? COUNT - 1 : nearest(pointer, kind);
      const active = pos(poses[selected], kind);
      const handle = rotationHandle(active, svg);
      const onHandle = operation === 'orientation' && Math.hypot(pointer.x - handle.x, pointer.y - handle.y) <= 24 * glyphScale(svg);
      if (onHandle) point = selected;
      if(point<0 && kind==='map') {
        event.preventDefault(); svg.focus({preventScroll:true});
        drag={type:'pan',before:copy(poses),mapCenter:{...mapCenter},mapScale,start:pointer,pointerId:event.pointerId,svg,kind};
        svg.setPointerCapture(event.pointerId); render(); return;
      }
      if (point < 0) return;
      selected = point;
      hover = -1;
      svg.focus({ preventScroll: true });
      if (operation === 'orientation' && mode !== 'endpoint' && !onHandle) {
        render();
        announce(`Waypoint ${selected + 1} selected. Drag its rotation handle to change its orientation.`);
        return;
      }
      event.preventDefault();
      const center = pos(poses[selected], kind);
      drag = { type:'edit', before: copy(poses), start: pointer, center, mapCenter:{...mapCenter}, mapScale, pointerId: event.pointerId, svg, kind,
        startAngle: Math.atan2(pointer.y - center.y, pointer.x - center.x), freeRotation: operation === 'orientation' && mode === 'endpoint' && !onHandle };
      svg.setPointerCapture(event.pointerId);
      render();
    }

    function moveDrag(event, svg, kind) {
      const pointer = showHand(event,svg,kind);
      if (!drag) {
        const next = editable() && mode !== 'endpoint' && (mode !== 'map' || kind === 'map') ? nearest(pointer, kind) : -1;
        if (next !== hover) { hover = next; renderSvg(svg, kind); }
        return;
      }
      if (event.pointerId !== drag.pointerId || svg !== drag.svg) return;
      if(drag.type==='pan') {
        mapCenter={...drag.mapCenter,x:drag.mapCenter.x-(pointer.x-drag.start.x)/drag.mapScale,y:drag.mapCenter.y-(pointer.y-drag.start.y)/drag.mapScale};
        renderSvg(mapSvg,'map'); return;
      }
      let delta;
      if (operation === 'position') {
        const scale = drag.kind === 'map' ? drag.mapScale : 1;
        delta = limitOffset(drag.before, anchor, selected, (pointer.x - drag.start.x) / scale, (pointer.y - drag.start.y) / scale);
      } else {
        const angle = drag.freeRotation ? (pointer.x - drag.start.x) / 140 : wrapAngle(Math.atan2(pointer.y - drag.center.y, pointer.x - drag.center.x) - drag.startAngle);
        // Proxy orientation maps directly; unlike translation it is not scaled.
        delta = { x: 0, y: 0, angle, axis:rotationAxis };
      }
      poses = applyOffset(drag.before, anchor, selected, delta);
      renderSvg(mainSvg, 'main');
      if (mode === 'map') renderSvg(mapSvg, 'map');
    }

    function finishDrag(event) {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const previous = drag;
      drag = null;
      if(event.pointerType==='touch') hand=null;
      if (previous.svg.hasPointerCapture(event.pointerId)) previous.svg.releasePointerCapture(event.pointerId);
      if (previous.type==='edit' && changed(previous.before, poses)) remember(previous.before);
      render();
      announce(previous.type==='pan'?'Map repositioned. Trajectory poses are unchanged.':`Waypoint ${selected + 1} ${operation === 'position' ? 'moved' : 'rotated'}. Correction propagated; execution remains paused.`);
    }

    function panMap(dx,dy) {
      if(drag)return;
      mapCenter={...mapCenter,x:mapCenter.x+dx/mapScale,y:mapCenter.y+dy/mapScale};
      renderSvg(mapSvg,'map'); announce('Map repositioned. Trajectory poses are unchanged.');
    }

    function keyboard(event) {
      if (event.key === 'Escape' && drag) { event.preventDefault(); cancelDrag(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); return; }
      if (['SELECT','BUTTON','SUMMARY','INPUT'].includes(event.target.tagName)) return;
      if(mode==='map' && !drag && event.key==='Home') {event.preventDefault();mapCenter={...poses[selected]};renderSvg(mapSvg,'map');return;}
      if(mode==='map' && event.altKey && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
        event.preventDefault();panMap(event.key==='ArrowLeft'?-60:event.key==='ArrowRight'?60:0,event.key==='ArrowUp'?-60:event.key==='ArrowDown'?60:0);return;
      }
      if (event.code === 'Space') { event.preventDefault(); primary(); return; }
      if (!editable() || drag) return;
      if (event.key === '[' || event.key === ']') {
        event.preventDefault(); setSelected(selected + (event.key === '[' ? -1 : 1)); return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const amount = event.shiftKey ? 16 : 4;
      let delta;
      if (operation === 'position') {
        const scale = mode === 'map' ? mapScale : 1;
        delta = limitOffset(poses, anchor, selected, (event.key === 'ArrowRight' ? amount : event.key === 'ArrowLeft' ? -amount : 0) / scale,
          (event.key === 'ArrowDown' ? amount : event.key === 'ArrowUp' ? -amount : 0) / scale);
      } else delta = { x: 0, y: 0, axis:rotationAxis, angle: (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) * (event.shiftKey ? 10 : 2) * Math.PI / 180 };
      const before = copy(poses);
      poses = applyOffset(before, anchor, selected, delta);
      if (changed(before, poses)) remember(before);
      render();
      announce(`Waypoint ${selected + 1} ${operation === 'position' ? 'moved' : 'rotated'}. Anchor remains fixed.`);
    }

    $$('.td-modes button').forEach(button => listen(button, 'click', () => {
      cancelDrag(); hand=null; mode = button.dataset.mode;
      if (mode === 'endpoint') selected = COUNT - 1;
      if (mode === 'map') mapCenter = { ...poses[selected] };
      render(); announce(`${modes[mode].label}. ${modes[mode].hint}`);
    }));
    $$('.td-operations button').forEach(button => listen(button, 'click', () => {
      cancelDrag(); operation = button.dataset.operation; render();
      announce(operation === 'orientation' ? `Orientation editing. Choose X, Y or Z to rotate in 3D. Current axis ${rotationAxis.toUpperCase()}.` : 'Position editing. Drag the selected waypoint.');
    }));
    $$('.td-rotation-axes button').forEach(button=>listen(button,'click',()=>{
      if(!editable()||drag)return;
      rotationAxis=button.dataset.axis;render();announce(`Rotate around ${rotationAxis.toUpperCase()}. Drag the handle or use arrow keys.`);
    }));
    listen(select, 'change', () => setSelected(Number(select.value)));
    listen($('[data-action="undo"]'), 'click', undo);
    listen($('[data-action="reset"]'), 'click', reset);
    listen($('[data-action="primary"]'), 'click', primary);
    listen($('[data-action="play-start"]'), 'click', () => startRun(true));
    listen($('[data-action="map-prev"]'), 'click', () => setSelected(selected - 1));
    listen($('[data-action="map-next"]'), 'click', () => setSelected(selected + 1));
    listen($('[data-map-scale]'),'change',()=>{
      if(drag){$('[data-map-scale]').value=String(mapScale);return;}
      mapScale=clamp(Number($('[data-map-scale]').value)||DEFAULT_MAP_SCALE,2,5);
      render();announce(`Map magnification ${mapScale} times. Translation is divided by ${mapScale}; orientation is unchanged.`);
    });
    listen($('[data-future-grippers]'),'change',e=>{futureGrippers=e.target.checked;render();});
    listen($('[data-action="map-center"]'),'click',()=>{if(!drag){mapCenter={...poses[selected]};renderSvg(mapSvg,'map');}});
    $$('[data-pan]').forEach(button=>listen(button,'click',()=>{
      const direction=button.dataset.pan;
      panMap(direction==='left'?-60:direction==='right'?60:0,direction==='up'?-60:direction==='down'?60:0);
    }));
    listen(container, 'keydown', keyboard);
    [[mainSvg, 'main'], [mapSvg, 'map']].forEach(([svg, kind]) => {
      listen(svg, 'pointerdown', e => beginDrag(e, svg, kind));
      listen(svg, 'pointerenter', e => showHand(e,svg,kind));
      listen(svg, 'pointermove', e => moveDrag(e, svg, kind));
      listen(svg, 'pointerup', e=>{finishDrag(e);if(e.pointerType==='touch'){hand=null;renderHand(svg,kind);}});
      listen(svg, 'pointercancel', ()=>{hand=null;cancelDrag();renderHand(svg,kind);});
      listen(svg, 'lostpointercapture', () => { if (drag && drag.svg === svg) cancelDrag(); });
      listen(svg, 'pointerleave', () => { if (!drag) { hand=null;hover = -1; renderSvg(svg, kind); } });
    });
    listen(doc, 'visibilitychange', () => { if (doc.hidden && (phase === 'preview' || phase === 'executing')) pause(); });
    const resizeObserver = new win.ResizeObserver(() => {
      if (destroyed) return;
      renderSvg(mainSvg, 'main');
      if (mode === 'map') renderSvg(mapSvg, 'map');
    });
    resizeObserver.observe(mainSvg);
    resizeObserver.observe(mapSvg);

    const api = {
      reset,
      getState: () => ({ mode, operation, rotationAxis, phase, anchor, selected, cursor, original: copy(base), poses: copy(poses), magnification: mapScale, mapCenter: { ...mapCenter }, historyLength: history.length, futureGrippers, futureGripperIndices:futureGripperIndices(COUNT,anchor), dragType:drag?.type||null }),
      destroy() {
        if (destroyed) return;
        cancelDrag(); stopAnimation(); destroyed = true; abort.abort(); resizeObserver.disconnect();
        container.replaceChildren(); container.classList.remove('trajectory-demo');
        delete container.dataset.mode; delete container.dataset.phase; delete container.dataset.operation;
        instances.delete(container);
      }
    };
    instances.set(container, api);
    render();
    return api;
  }

  mountTrajectoryDemo.math = Object.freeze({ weights, applyOffset, limitOffset, originalPlan, futureGripperIndices });
  mountTrajectoryDemo.glyphs = Object.freeze({handSVG,gripperSVG});
  global.ARISEGlyphs=mountTrajectoryDemo.glyphs;
  if (typeof module !== 'undefined' && module.exports) module.exports = mountTrajectoryDemo;
  else global.mountTrajectoryDemo = mountTrajectoryDemo;
})(typeof window !== 'undefined' ? window : globalThis);
