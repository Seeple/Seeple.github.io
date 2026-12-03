/* Recorded robot footage with image-space position and a 3D orientation preview.
 * No robot connection; playback and target matching do not measure control quality.
 */
(function (global) {
  'use strict';
  const W = 960, H = 540;
  const instances = new WeakMap();
  let serial = 0;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const radians = d => d * Math.PI / 180;
  const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const clone = x => JSON.parse(JSON.stringify(x));
  const safePath = p => typeof p === 'string' && /^(?:assets|data)\/[a-zA-Z0-9_.\/-]+$/.test(p) && !p.split('/').includes('..');

  function validateScenes(input) {
    if (!input || !Array.isArray(input.tasks) || !input.tasks.length) throw Error('No recorded tasks are available.');
    const seen = new Set();
    input.tasks.forEach(task => {
      if (!task.id || seen.has(task.id) || !task.title || !safePath(task.video) || !Array.isArray(task.edits) || !task.edits.length) throw Error('The recorded-task data is incomplete.');
      seen.add(task.id);
      if (task.poster && !safePath(task.poster)) throw Error('Invalid task poster.');
      let previousResume = -1;
      task.edits.forEach(edit => {
        const base = edit.baseWaypoints, target = edit.targetWaypoints;
        if (!Array.isArray(base) || base.length < 2 || !Array.isArray(target) || base.length !== target.length || !Number.isInteger(edit.selected) || edit.selected >= base.length || !Number.isInteger(edit.anchor) || edit.anchor < 0 || edit.anchor >= edit.selected) throw Error('Invalid selected trajectory waypoint.');
        const method=edit.selectionMethod||'endpoint';
        if(!['endpoint','magnified-map'].includes(method)||(method==='endpoint'&&edit.selected!==base.length-1))throw Error('Invalid selection method.');
        if(method==='magnified-map'){
          const map=edit.magnifiedMap;
          if(edit.selected===base.length-1||!map||!Array.isArray(map.baseWaypoints)||map.baseWaypoints.length!==base.length||!map.baseWaypoints.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1))||!Number.isFinite(map.scale)||map.scale<1||map.scale>10)throw Error('Invalid magnified-map projection.');
        }
        if (![...base, ...target].every(p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) throw Error('Invalid frame coordinates.');
        if (![edit.pauseTime, edit.resumeTime, edit.baseAngle, edit.targetAngle].every(Number.isFinite) || edit.pauseTime < 0 || edit.pauseTime <= previousResume || edit.resumeTime <= edit.pauseTime || (task.duration && edit.resumeTime >= task.duration)) throw Error('Invalid edit timing.');
        if (!safePath(edit.pauseFrame) || !safePath(edit.targetFrame)) throw Error('Missing recorded edit frame.');
        if (!(edit.tolerances?.position > 0 && edit.tolerances.position < .2 && edit.tolerances?.angle > 0 && edit.tolerances.angle <= 30)) throw Error('Invalid matching tolerance.');
        ['baseOrientation','targetOrientation'].forEach(key=>{if(edit[key]&&(!Array.isArray(edit[key])||edit[key].length!==4||!edit[key].every(Number.isFinite)||Math.hypot(...edit[key])<1e-9))throw Error('Invalid orientation reference.');});
        if (base.slice(0, edit.anchor + 1).some((p, i) => Math.hypot(p[0] - target[i][0], p[1] - target[i][1]) > .0001)) throw Error('The fixed prefix must agree in both projections.');
        previousResume = edit.resumeTime;
      });
    });
    return input;
  }

  function mountRealRobotDemo(container, options = {}) {
    if (!container?.ownerDocument) throw new TypeError('A container element is required.');
    instances.get(container)?.destroy();
    const doc = container.ownerDocument, win = doc.defaultView;
    const Pose = win.ARISE3D;
    if (!Pose) throw Error('Load orientation-3d.js before the recorded demonstration.');
    const uid = `rr-${++serial}`, abort = new win.AbortController();
    let tasks = [], taskIndex = 0, editIndex = 0, phase = 'loading', operation = 'position';
    let points = [], orientation = Pose.identity(), axis = 'z', matched = { position: false, orientation: false };
    let touched = { position: false, orientation: false }, zoom = 1, pan = 0, drag = null, hand = null;
    let epoch = 0, timer = 0, frameCallback = 0, allowedSeek = null, destroyed = false;
    let waiting = new Set(), failedMessage = '';
    let zoomFocus = [.5,.5];
    let frameRequest=0,frameSource='',frameReady=false;
    const decodedFrames=new Map();
    container.classList.add('real-robot-demo');
    container.innerHTML = `
      <div class="rr-task-tabs" role="tablist" aria-label="Recorded robot task"></div>
      <div class="rr-layout">
        <div class="rr-player">
          <div class="rr-stage">
            <div class="rr-world"><video class="rr-video" muted playsinline preload="none" disablepictureinpicture disableremoteplayback tabindex="-1" aria-label="Recorded robot task"></video><img class="rr-pause-frame" alt="Recorded frame at the start of human editing" hidden></div><svg class="rr-canvas" viewBox="0 0 960 540" role="group" tabindex="0" aria-label="Edit the selected trajectory waypoint" aria-describedby="${uid}-hint ${uid}-keys" hidden></svg>
            <div class="rr-view-controls" aria-label="View controls"><div role="group" aria-label="Pan view"><span>Pan</span><button type="button" data-view="left" aria-label="Pan view left">←</button><button type="button" data-view="right" aria-label="Pan view right">→</button></div><div role="group" aria-label="Zoom view"><span>Zoom</span><button type="button" data-view="out" aria-label="Zoom out">−</button><button type="button" data-view="in" aria-label="Zoom toward trajectory">+</button></div></div>
            <div class="rr-prompt" role="status" aria-live="polite">Loading recorded tasks…</div>
          </div>
          <div class="rr-controls"><div class="rr-operations" role="group" aria-label="Edit operation"><button type="button" data-operation="position" aria-pressed="true">Position</button><button type="button" data-operation="orientation" aria-pressed="false">Orientation</button></div><div class="rr-play-controls"><button type="button" data-action="restart">Restart</button><button type="button" class="rr-primary" data-action="primary" disabled>Start video</button></div></div>
          <div class="rr-axis-controls" role="group" aria-label="Rotation axis"><span>Rotation axis</span><button type="button" data-axis="x" aria-pressed="false">X · Roll</button><button type="button" data-axis="y" aria-pressed="false">Y · Pitch</button><button type="button" data-axis="z" aria-pressed="true">Z · Yaw</button></div>
          <p class="rr-hint" id="${uid}-hint"></p>
        </div>
        <aside class="rr-reference" aria-label="Robot status and editing target"><h4>Policy status</h4><p class="rr-phase" role="status" aria-live="polite"></p><p class="rr-edit-number"></p><div class="rr-target-image"><img alt="Recorded task and correction reference" loading="lazy"><span>Recorded result</span></div><ol class="rr-checklist"><li data-match="position"><span class="rr-check-icon" aria-hidden="true">1</span><div><strong>Position</strong><span class="rr-match-detail">Move to the dashed target</span></div></li><li data-match="orientation"><span class="rr-check-icon" aria-hidden="true">2</span><div><strong>Orientation · 3 axes</strong><span class="rr-match-detail">Align the gripper</span></div></li></ol><div class="rr-axis-guidance" aria-label="Rotation alignment by axis">${['x','y','z'].map((a,i)=>`<div class="rr-axis-guide" data-guide-axis="${a}"><div class="rr-axis-guide-heading"><button type="button" data-guide-select="${a}">${a.toUpperCase()} · ${['Roll','Pitch','Yaw'][i]}</button><span data-axis-status></span></div><p data-axis-detail></p><div class="rr-axis-nudges"><button type="button" data-nudge-axis="${a}" data-sign="-1" aria-label="Rotate ${a.toUpperCase()} minus one degree">−1°</button><button type="button" data-nudge-axis="${a}" data-sign="1" aria-label="Rotate ${a.toUpperCase()} plus one degree">+1°</button></div></div>`).join('')}</div><button type="button" class="rr-align" data-action="align" disabled>Align to recording</button><p class="rr-source-note"></p></aside>
      </div>
      <div class="rr-footer"><p>Recorded replay with a 3D gripper preview. Position follows the video; orientation uses a visual reference, not a recovered robot pose.</p><details><summary>Keyboard controls</summary><p id="${uid}-keys">Focus the trajectory. Arrow keys move the selected waypoint in Position mode or rotate about X, Y or Z in Orientation mode; hold Shift for a larger change. The side panel gives signed rotation directions and 1° steps. Escape cancels a drag. Align to recording completes both edits; Resume action continues the video.</p></details></div>
      <p class="rr-sr-only" data-announcement role="status" aria-live="polite"></p>`;
    const $ = s => container.querySelector(s), $$ = s => [...container.querySelectorAll(s)];
    const video = $('.rr-video'), svg = $('.rr-canvas'), frame = $('.rr-pause-frame');
    const listen = (el, type, fn) => el.addEventListener(type, fn, {signal: abort.signal});
    const currentTask = () => tasks[taskIndex];
    const currentEdit = () => currentTask()?.edits[editIndex];
    const isEditing = () => phase === 'editing' || phase === 'matched';
    const editOrientation = (edit, target=false) => Pose.normalize(edit?.[target?'targetOrientation':'baseOrientation'] || Pose.axisAngle('z',radians(edit?.[target?'targetAngle':'baseAngle'] || 0)));
    const usesMap = () => currentEdit()?.selectionMethod==='magnified-map';
    const proxyPoints = (source=points) => usesMap()?source.map((p,i)=>currentEdit().magnifiedMap.baseWaypoints[i].map((v,j)=>v+(p[j]-currentEdit().baseWaypoints[i][j])*currentEdit().magnifiedMap.scale)):source;
    const editPoint = () => svgPoint(proxyPoints()[currentEdit().selected]);
    // Each signed twist is the optimal next rotation about that world/view
    // axis. Recompute after every change: compound rotations couple the axes.
    function rotationErrors(q) {
      const inverse=[-q[0],-q[1],-q[2],q[3]];
      let delta=Pose.multiply(editOrientation(currentEdit(),true),inverse);
      if(delta[3]<0)delta=delta.map(v=>-v);
      return Object.fromEntries(['x','y','z'].map((a,i)=>[a,2*Math.atan2(delta[i],delta[3])*180/Math.PI]));
    }
    function axisGuidance() {
      if(!currentEdit())return {};
      const error=rotationErrors(orientation),initial=rotationErrors(editOrientation(currentEdit()));
      const tolerance=Math.max(8,currentEdit().tolerances.angle*1.7)/Math.sqrt(3);
      return Object.fromEntries(['x','y','z'].map(a=>{
        const progress=Math.abs(initial[a])-Math.abs(error[a]);
        const aligned=matched.orientation||(Math.abs(error[a])<=tolerance&&(Math.abs(initial[a])<.1||progress>=Math.min(Math.abs(initial[a])*.15,.5)||Math.abs(error[a])<.05));
        return [a,{error:matched.orientation?0:error[a],aligned}];
      }));
    }
    function renderGuidance() {
      const active=isEditing(),guidance=axisGuidance();
      $('.rr-axis-guidance').hidden=!active;
      for(const row of $$('.rr-axis-guide')){
        const a=row.dataset.guideAxis,g=guidance[a],aligned=active&&!!g?.aligned;
        row.dataset.aligned=String(aligned);row.classList.toggle('rr-axis-done',aligned);
        row.querySelector('[data-axis-status]').textContent=aligned?'✓ Aligned':active?'Adjust':'Waiting';
        const magnitude=Math.max(.1,Math.round(Math.abs(g?.error||0)*10)/10);
        row.querySelector('[data-axis-detail]').textContent=!active?'Available at the next pause':aligned?`${a.toUpperCase()} is aligned. Keep this axis unchanged.`:`Rotate ${g.error>0?'+':'−'}${a.toUpperCase()} by about ${magnitude}°. Drag ${g.error>0?'right':'left'} or use ${g.error>0?'+':'−'}1°.`;
        row.querySelector('[data-guide-select]').setAttribute('aria-pressed',String(axis===a&&operation==='orientation'));
        row.querySelectorAll('button').forEach(b=>{b.disabled=phase!=='editing'||matched.orientation;});
      }
    }
    const viewOffset = () => ({x:(1-zoom)*zoomFocus[0]*W+pan*W/100,y:(1-zoom)*zoomFocus[1]*H});
    const fromViewport = p => {const o=viewOffset();return {x:(p.x-o.x)/zoom,y:(p.y-o.y)/zoom};};
    const announce = s => { $('[data-announcement]').textContent = s; };
    function clearFrame() {
      frameRequest++;frameSource='';frameReady=false;frame.hidden=true;frame.removeAttribute('src');
    }
    function decodeFrame(source) {
      if(decodedFrames.has(source))return decodedFrames.get(source);
      const image=new win.Image();image.decoding='async';image.src=source;
      const decoded=image.decode().then(()=>image.naturalWidth>0?image:null).catch(()=>null);
      decodedFrames.set(source,decoded);
      decoded.then(result=>{if(!result&&decodedFrames.get(source)===decoded)decodedFrames.delete(source);});
      return decoded;
    }
    function preloadTaskFrames() {
      currentTask().edits.forEach(edit=>{decodeFrame(edit.pauseFrame);decodeFrame(edit.targetFrame);});
    }
    function showFrame(source) {
      const request=++frameRequest,run=epoch;
      frameSource=source;frameReady=false;frame.hidden=true;frame.removeAttribute('src');
      const isCurrent=()=>!destroyed&&request===frameRequest&&run===epoch&&frameSource===source;
      // A decoded offscreen image warms the resource; decode the actual DOM
      // image too before covering the paused video. Every async step is scoped.
      decodeFrame(source).then(async image=>{
        if(!image||!isCurrent())return;
        frame.src=source;
        try{await frame.decode();}catch{return;}
        if(!isCurrent()||!frame.naturalWidth)return;
        frameReady=true;
        frame.alt=source===currentEdit()?.targetFrame?'Recorded corrected trajectory':'Recorded frame at the start of human editing';
        render();
      });
    }
    const clearWatcher = () => {
      win.clearTimeout(timer); timer = 0;
      if (frameCallback && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameCallback);
      frameCallback = 0;
    };
    function cancelAsync() {
      epoch++; clearWatcher();clearFrame();
      waiting.forEach(cancel => cancel()); waiting.clear();
      allowedSeek = null;
      video.pause();
      if (drag) cancelDrag();
    }
    function eventOnce(type, timeout = 15000) {
      return new Promise(resolve => {
        let timeoutId;
        const finish = value => { video.removeEventListener(type, okay); video.removeEventListener('error', bad); win.clearTimeout(timeoutId); waiting.delete(cancel); resolve(value); };
        const okay = () => finish(true), bad = () => finish(false), cancel = () => finish(false);
        waiting.add(cancel); video.addEventListener(type, okay, {once:true}); video.addEventListener('error', bad, {once:true});
        timeoutId = win.setTimeout(bad, timeout);
      });
    }
    async function seekTo(time, run) {
      if (run !== epoch || destroyed) return false;
      if (Math.abs(video.currentTime - time) < .001 && !video.seeking) return true;
      allowedSeek = time;
      const done = eventOnce('seeked');
      video.currentTime = time;
      const okay = await done;
      if (run !== epoch || destroyed) return false;
      allowedSeek = null;
      return okay;
    }
    function failure(message) {
      clearWatcher(); video.pause(); phase = 'error'; failedMessage = message; render(); announce(message);
    }
    function screenScale() { return clamp(720 / Math.max(160, svg.getBoundingClientRect().width*zoom), .35, 3.2); }
    function renderGlyph(x, y, q, scale, ghost) {
      return Pose.gripperSVG({x,y,orientation:q,scale:.55*scale,opacity:ghost?.55:1,ghost})+Pose.axesSVG({x,y,orientation:q,scale:.65*scale,length:31,labels:!ghost});
    }
    function svgPoint(p) { return {x:p[0]*W,y:p[1]*H}; }
    function path(points) { return points.map((p,i)=>`${i?'L':'M'}${p[0]*W} ${p[1]*H}`).join(' '); }
    function handle() {
      const p = editPoint();
      const radius = 50 * screenScale();
      const spin=axis==='x'?-Math.PI/4:axis==='y'?-3*Math.PI/4:0;
      return {x:p.x+radius*Math.cos(spin),y:p.y+radius*Math.sin(spin),radius};
    }
    function renderSvg() {
      if (!(phase==='editing'||phase==='matched'&&!frameReady) || !points.length) { svg.innerHTML = ''; return; }
      const edit = currentEdit(), selected = edit.selected, p = editPoint(), target = svgPoint(proxyPoints(edit.targetWaypoints)[selected]), scale = screenScale();
      const drawTrajectory=(current,base,target,map)=>{
        const glyphScale=map?scale:usesMap()?scale*.55:scale;
        let drawing=`<g data-trajectory-view="${map?'map':'robot'}"><path class="rr-target-path" d="${path(target)}"/><path class="rr-base-path" d="${path(base)}"/><path class="rr-edited-path" d="${path(current.slice(edit.anchor))}"/><path class="rr-prefix-path" d="${path(current.slice(0,edit.anchor+1))}"/>`;
        current.forEach((v,i)=>{const a=svgPoint(v);drawing+=`<circle data-waypoint="${i}" class="rr-waypoint ${i<=edit.anchor?'rr-fixed':''}" cx="${a.x}" cy="${a.y}" r="${(i===selected?7:3.5)*glyphScale}"/>`;});
        const a=svgPoint(current[selected]),t=svgPoint(target[selected]);
        drawing+=`<circle class="rr-target-ring" cx="${t.x}" cy="${t.y}" r="${15*glyphScale}"/>${renderGlyph(t.x,t.y,editOrientation(edit,true),glyphScale,true)}${renderGlyph(a.x,a.y,orientation,glyphScale,false)}<circle class="rr-selected-ring" data-selected-waypoint="${selected}" cx="${a.x}" cy="${a.y}" r="${12*glyphScale}"/>`;
        return drawing+'</g>';
      };
      let content='<title>Selected waypoint and recorded target</title><desc>Clay is your correction; olive is the target. The executed prefix stays fixed. Cable Routing uses the enlarged trajectory at the left to edit its middle waypoint.</desc>';
      content+=drawTrajectory(points,edit.baseWaypoints,edit.targetWaypoints,false);
      if(usesMap())content+=drawTrajectory(proxyPoints(),proxyPoints(edit.baseWaypoints),proxyPoints(edit.targetWaypoints),true);
      if (phase==='editing' && operation==='orientation' && !matched.orientation) {
        const h=handle();content+=`<circle class="rr-rotation-ring" cx="${p.x}" cy="${p.y}" r="${h.radius}"/><line class="rr-rotation-arm" x1="${p.x}" y1="${p.y}" x2="${h.x}" y2="${h.y}"/><circle data-rotation-handle data-axis="${axis}" class="rr-rotation-handle" cx="${h.x}" cy="${h.y}" r="${9*scale}"/>`;
      }
      const offset=viewOffset();
      content=`<g data-world-overlay transform="translate(${offset.x} ${offset.y}) scale(${zoom})">${content}</g>`;
      if(hand&&phase==='editing'&&win.ARISEGlyphs?.handSVG)content+=`<g data-hand-overlay data-x="${hand.x}" data-y="${hand.y}" pointer-events="none">${win.ARISEGlyphs.handSVG({x:hand.x,y:hand.y,scale:.75*screenScale()*zoom,pinching:!!drag,opacity:.94})}</g>`;
      svg.style.cursor=win.ARISEGlyphs?.handSVG?'none':'grab';
      svg.innerHTML=content;
      svg.setAttribute('aria-label',`${usesMap()?'Magnified map: selected middle waypoint. ':''}${operation==='position'?'Move the selected waypoint':`Rotate the selected waypoint about ${axis.toUpperCase()}`}. ${matched[operation]?'This target is matched.':'Use arrow keys or drag to match the ghost preview.'}`);
    }
    function updateView() {
      const offset=viewOffset(),canView=tasks.length>0&&!['loading','error'].includes(phase);
      $('.rr-world').style.transformOrigin='0 0';
      $('.rr-world').style.transform=`translate(${offset.x/W*100}%,${offset.y/H*100}%) scale(${zoom})`;
      $('.rr-view-controls').hidden=!canView;
      $('[data-view="in"]').disabled=!canView||zoom>=2.5;
      $('[data-view="out"]').disabled=!canView||zoom<=1;
      $('[data-view="left"]').disabled=!canView||pan<=-35;
      $('[data-view="right"]').disabled=!canView||pan>=35;
      renderSvg();
    }
    function playbackLabel() {
      const time=video.currentTime,segments=currentTask()?.playbackSegments||[];
      const segment=segments.find(s=>time>=s.start&&time<s.end);
      if(segment)return segment.state==='execute-edited'?'Execute edited trajectory':'Policy inference';
      return editIndex===0?'Policy inference':'Robot execution';
    }
    function renderStatus() {
      const prompts={loading:'Loading recorded tasks…',ready:'Ready to start',starting:'Loading video…',playing:playbackLabel(),paused:'Video paused',editing:'Pause & edit',matched:'Both targets matched',resuming:'Resume edited trajectory',complete:'Recorded task complete',error:failedMessage};
      for(const selector of ['.rr-prompt','.rr-phase']){const element=$(selector);if(element.textContent!==prompts[phase])element.textContent=prompts[phase];}
      const heading=isEditing()?'Match the recorded edit':'Policy status';if($('.rr-reference h4').textContent!==heading)$('.rr-reference h4').textContent=heading;
    }
    function render() {
      if (destroyed) return;
      container.dataset.phase=phase;container.dataset.operation=operation;
      const task=currentTask(),edit=currentEdit(),editing=isEditing();
      $$('.rr-task-tabs button').forEach((b,i)=>{b.setAttribute('aria-selected',String(i===taskIndex));b.tabIndex=i===taskIndex?0:-1;});
      renderStatus();
      svg.toggleAttribute('hidden',!(phase==='editing'||phase==='matched'&&!frameReady));frame.hidden=!(editing||phase==='resuming')||!frameReady;
      $$('.rr-operations button').forEach(b=>{b.setAttribute('aria-pressed',String(operation===b.dataset.operation));b.disabled=!editing||matched[b.dataset.operation];});
      $('.rr-axis-controls').hidden=operation!=='orientation'||!editing;
      $$('.rr-axis-controls button').forEach(b=>{b.setAttribute('aria-pressed',String(axis===b.dataset.axis));b.disabled=phase!=='editing'||matched.orientation;});
      $('[data-action="align"]').disabled=phase!=='editing';
      const primary=$('[data-action="primary"]');
      primary.textContent=phase==='ready'||phase==='error'?'Start video':phase==='matched'?'Resume action':phase==='complete'?'Replay task':phase==='paused'?'Continue video':phase==='playing'?'Pause video':phase==='editing'?'Match both targets':'Loading…';
      primary.disabled=['loading','starting','editing','resuming'].includes(phase);
      $('[data-action="restart"]').disabled=!tasks.length;
      $('.rr-edit-number').textContent=task?`Edit ${Math.min(editIndex+1,task.edits.length)} of ${task.edits.length} · ${usesMap()?'Magnified map · Middle waypoint selected':'Endpoint selected'}`:'';
      $$('.rr-checklist li').forEach(li=>{const key=li.dataset.match;li.classList.toggle('rr-done',editing&&matched[key]);li.querySelector('.rr-check-icon').textContent=editing&&matched[key]?'✓':key==='position'?'1':'2';let detail=key==='position'?'Move toward the dashed target':'Match the 3D gripper preview';if(editing&&edit&&points.length&&key==='position'){const p=points[edit.selected],t=edit.targetWaypoints[edit.selected],directions=[];if(Math.abs(t[0]-p[0])>.0001)directions.push(t[0]<p[0]?'left':'right');if(Math.abs(t[1]-p[1])>.0001)directions.push(t[1]<p[1]?'up':'down');if(directions.length)detail='Move '+directions.join(' and ');}li.querySelector('.rr-match-detail').textContent=!editing?'Available at the next pause':matched[key]?'Matched':detail;});
      const hints={position:usesMap()?'Drag the highlighted middle waypoint on the enlarged trajectory at the left. The gripper-side path follows the same correction.':'Drag anywhere in the frame toward the dashed target. Or choose Align to recording to continue watching.',orientation:`Choose X, Y or Z, then ${usesMap()?'drag the highlighted middle waypoint in the left magnified map':'drag'} left or right. Follow the signed axis hints, or use the ±1° buttons. Current axis: ${axis.toUpperCase()}.`};
      $('.rr-hint').textContent=phase==='editing'?hints[operation]:phase==='matched'?'Both edits match. Resume the recording to see the robot continue.':phase==='ready'?'The video pauses automatically when it is time to edit.':phase==='complete'?'Replay this task or choose another recorded example.':phase==='error'?failedMessage:'The next recorded intervention will pause automatically.';
      $('.rr-source-note').textContent=phase==='matched'?'Both edits are aligned. Resume action continues the recorded robot execution.':phase==='editing'?'Position matches the recorded projection. The three-axis gripper is an illustrative orientation reference.':'The video pauses at each recorded intervention. You can try editing or align both targets in one click.';
      renderGuidance();updateView();
    }
    function resetEditState() {
      const edit=currentEdit();
      points=edit?clone(edit.baseWaypoints):[];orientation=editOrientation(edit);
      matched={position:false,orientation:false};touched={position:false,orientation:false};operation='position';axis='z';hand=null;
    }
    function chooseTask(index) {
      cancelAsync();taskIndex=index;editIndex=0;resetEditState();zoom=1;pan=0;zoomFocus=[.5,.5];phase='ready';failedMessage='';
      video.removeAttribute('src');video.load();video.poster=currentTask().poster||currentEdit().pauseFrame;
      video.setAttribute('aria-label',`${currentTask().title}: recorded robot execution`);
      $('.rr-target-image img').src=currentTask().poster||currentEdit().pauseFrame;render();
    }
    async function pauseForEdit() {
      if (phase!=='playing') return;
      clearWatcher();video.pause();const run=epoch;phase='editing';resetEditState();
      showFrame(currentEdit().pauseFrame);$('.rr-target-image img').src=currentEdit().targetFrame;render();
      announce(`Edit trajectory. ${currentTask().title}, edit ${editIndex+1}. ${usesMap()?'Edit the middle waypoint in the magnified map.':'Endpoint selected.'} Match position and orientation.`);
      await seekTo(currentEdit().pauseTime,run);
      if(run===epoch&&isEditing())svg.focus({preventScroll:true});
    }
    function watch() {
      clearWatcher(); if(phase!=='playing')return;
      const run=epoch;
      const check=()=>{
        if(run!==epoch||phase!=='playing')return;
        const edit=currentEdit();
        if(edit&&video.currentTime>=edit.pauseTime-.012){pauseForEdit();return;}
        timer=win.setTimeout(check,edit?clamp((edit.pauseTime-video.currentTime)*1000,8,45):45);
      };
      const perFrame=()=>{frameCallback=0;if(run!==epoch||phase!=='playing')return;const edit=currentEdit();if(edit&&video.currentTime>=edit.pauseTime-.012){pauseForEdit();return;}if(video.requestVideoFrameCallback)frameCallback=video.requestVideoFrameCallback(perFrame);};
      if(video.requestVideoFrameCallback)frameCallback=video.requestVideoFrameCallback(perFrame);
      check();
    }
    async function play(run) {
      if(run!==epoch||destroyed)return;
      phase='playing';render();watch();
      try { await video.play(); } catch(e) {if(run===epoch&&!destroyed&&phase==='playing')failure('Video playback could not start. Choose Start video to retry.');return;}
      if(run!==epoch||destroyed)return;
      if(phase!=='playing'){video.pause();return;}
    }
    async function start() {
      cancelAsync();editIndex=0;resetEditState();zoom=1;pan=0;zoomFocus=[.5,.5];const run=epoch;phase='starting';render();
      preloadTaskFrames();
      video.src=currentTask().video;video.preload='auto';const metadata=eventOnce('loadedmetadata');video.load();
      if(!await metadata){if(run===epoch)failure('The recording could not be loaded. Choose Start video to retry.');return;}
      if(run!==epoch||destroyed)return;
      await play(run);
    }
    async function resume() {
      if(phase!=='matched'||!matched.position||!matched.orientation)return;
      const resumeTime=currentEdit().resumeTime,run=epoch;phase='resuming';render();
      if(!await seekTo(resumeTime,run)){if(run===epoch)failure('The recording could not resume. Restart the task to try again.');return;}
      if(run!==epoch||destroyed)return;
      editIndex++;await play(run);
    }
    function pausePlayback() {
      if(phase==='playing'){clearWatcher();video.pause();phase='paused';render();}
      else if(phase==='starting'){cancelAsync();phase='ready';render();}
      else if(phase==='resuming'){cancelAsync();phase='matched';showFrame(currentEdit().targetFrame);render();}
    }
    function primary() {
      if(['ready','complete','error'].includes(phase))start();
      else if(phase==='matched')resume();
      else if(phase==='playing'){clearWatcher();video.pause();phase='paused';render();}
      else if(phase==='paused')play(epoch);
    }
    function checkMatch() {
      const edit=currentEdit();
      const selected=points[edit.selected],target=edit.targetWaypoints[edit.selected],base=edit.baseWaypoints[edit.selected];
      const pixelsPerUnit=svg.getBoundingClientRect().width*zoom*(usesMap()?edit.magnifiedMap.scale:1);
      const distance=(a,b)=>Math.hypot(a[0]-b[0],(a[1]-b[1])*H/W)*pixelsPerUnit;
      const initialDistance=distance(base,target),remainingDistance=distance(selected,target);
      const positionTolerance=Math.max(14,edit.tolerances.position*pixelsPerUnit*1.8);
      // A generous hit region still requires net progress toward the target.
      const positionProgress=initialDistance-remainingDistance>=Math.min(initialDistance*.18,2);
      if(touched.position&&!matched.position&&positionProgress&&remainingDistance<=positionTolerance){movePosition(points,target[0]-selected[0],target[1]-selected[1]);matched.position=true;announce('Position matched.');}
      const targetOrientation=editOrientation(edit,true),remainingAngle=Pose.angleBetween(orientation,targetOrientation);
      // The axis hints and acceptance use the same per-axis progress gates.
      // A second total-improvement gate could leave all three rows green while
      // still rejecting the pose after a visitor has explored X/Y rotation.
      if(touched.orientation&&!matched.orientation&&Object.values(axisGuidance()).every(g=>g.aligned)&&remainingAngle<=radians(Math.max(8,edit.tolerances.angle*1.7))){matched.orientation=true;orientation=targetOrientation;announce('All three orientation axes aligned.');}
      if(matched.position&&matched.orientation)completeMatch();
      else if(matched[operation])operation=matched.position?'orientation':'position';
      render();
    }
    function completeMatch() {
      const edit=currentEdit();points=clone(edit.targetWaypoints);orientation=editOrientation(edit,true);
      matched={position:true,orientation:true};hand=null;phase='matched';showFrame(edit.targetFrame);
      announce('Both targets matched. Resume action is now available.');
    }
    function alignToTarget() {
      if(phase!=='editing')return;
      cancelDrag();touched={position:true,orientation:true};completeMatch();render();
    }
    function movePosition(before,dx,dy) {
      const edit=currentEdit(),base=before;
      let factor=1;
      const weights=base.map((_,i)=>i<=edit.anchor?0:i===edit.selected?1:i<edit.selected?1-Math.exp(-2*(i-edit.anchor)/(edit.selected-edit.anchor)):Math.exp(-2*(i-edit.selected)/(base.length-1-edit.selected)));
      base.forEach((p,i)=>{const x=dx*weights[i],y=dy*weights[i];if(x>0)factor=Math.min(factor,(1-p[0])/x);if(x<0)factor=Math.min(factor,-p[0]/x);if(y>0)factor=Math.min(factor,(1-p[1])/y);if(y<0)factor=Math.min(factor,-p[1]/y);});
      if(usesMap())proxyPoints(base).forEach((p,i)=>{const x=dx*weights[i]*edit.magnifiedMap.scale,y=dy*weights[i]*edit.magnifiedMap.scale;if(x>0)factor=Math.min(factor,(1-p[0])/x);if(x<0)factor=Math.min(factor,-p[0]/x);if(y>0)factor=Math.min(factor,(1-p[1])/y);if(y<0)factor=Math.min(factor,-p[1]/y);});
      points=base.map((p,i)=>[p[0]+dx*weights[i]*factor,p[1]+dy*weights[i]*factor]);
    }
    function viewportPoint(event) {
      // The fixed SVG is the viewport; invert the media zoom only once below.
      // Its CTM also accounts for subpixel SVG letterboxing at the stage border.
      return new win.DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    }
    function localPoint(event) {return fromViewport(viewportPoint(event));}
    function beginDrag(event) {
      if(event.button!==0||phase!=='editing'||matched[operation]||drag)return;
      const p=localPoint(event);
      if(usesMap()){
        const chosen=editPoint(),h=handle(),radius=27*screenScale();
        if(Math.hypot(p.x-chosen.x,p.y-chosen.y)>radius&&(operation!=='orientation'||Math.hypot(p.x-h.x,p.y-h.y)>radius))return;
      }
      drag={id:event.pointerId,start:p,startClientX:event.clientX,startClientY:event.clientY,before:clone(points),orientation:[...orientation],operation,axis,changed:false};
      hand=viewportPoint(event);renderSvg();svg.setPointerCapture(event.pointerId);svg.focus({preventScroll:true});event.preventDefault();
    }
    function moveDrag(event) {
      if(phase!=='editing')return;
      const p=localPoint(event);hand=viewportPoint(event);
      if(!drag){renderSvg();return;}
      if(event.pointerId!==drag.id)return;
      if(drag.operation==='position'){const mapScale=usesMap()?currentEdit().magnifiedMap.scale:1;movePosition(drag.before,(p.x-drag.start.x)/W/mapScale,(p.y-drag.start.y)/H/mapScale);}
      else orientation=Pose.multiply(Pose.axisAngle(drag.axis,radians((event.clientX-drag.startClientX)*.5)),drag.orientation);
      if(drag.operation==='position'){if(Math.hypot(event.clientX-drag.startClientX,event.clientY-drag.startClientY)>.5)drag.changed=true;}else if(Pose.angleBetween(orientation,drag.orientation)>radians(.1))drag.changed=true;
      renderSvg();renderGuidance();event.preventDefault();
    }
    function finishDrag(event) {
      if(!drag||event.pointerId!==drag.id)return;
      const d=drag;drag=null;if(event.pointerType==='touch')hand=null;
      if(d.changed)touched[d.operation]=true;
      if(svg.hasPointerCapture(d.id))svg.releasePointerCapture(d.id);
      checkMatch();
    }
    function cancelDrag() {
      if(!drag)return;const d=drag;drag=null;points=d.before;orientation=d.orientation;
      if(svg.hasPointerCapture(d.id))svg.releasePointerCapture(d.id);renderSvg();renderGuidance();
    }
    function keyboard(event) {
      if(event.key==='Escape'&&drag){event.preventDefault();cancelDrag();return;}
      if(event.target!==svg||phase!=='editing'||matched[operation]||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();
      const sign=['ArrowLeft','ArrowUp'].includes(event.key)?-1:1;
      if(operation==='position'){
        const step=(event.shiftKey?.02:.004)/zoom/(usesMap()?currentEdit().magnifiedMap.scale:1);movePosition(points,event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0);
      }else orientation=Pose.multiply(Pose.axisAngle(axis,radians(sign*(event.shiftKey?10:2))),orientation);
      touched[operation]=true;checkMatch();
    }
    $$('.rr-operations button').forEach(b=>listen(b,'click',()=>{cancelDrag();operation=b.dataset.operation;render();svg.focus({preventScroll:true});}));
    $$('.rr-axis-controls button').forEach(b=>listen(b,'click',()=>{cancelDrag();axis=b.dataset.axis;render();svg.focus({preventScroll:true});}));
    $$('[data-guide-select]').forEach(b=>listen(b,'click',()=>{cancelDrag();axis=b.dataset.guideSelect;operation='orientation';render();svg.focus({preventScroll:true});}));
    $$('[data-nudge-axis]').forEach(b=>listen(b,'click',()=>{if(phase!=='editing'||matched.orientation)return;cancelDrag();axis=b.dataset.nudgeAxis;operation='orientation';orientation=Pose.multiply(Pose.axisAngle(axis,radians(Number(b.dataset.sign))),orientation);touched.orientation=true;checkMatch();}));
    $$('[data-view]').forEach(b=>listen(b,'click',()=>{cancelDrag();const action=b.dataset.view;if(action==='in'){if(zoom===1&&currentEdit())zoomFocus=[...proxyPoints()[currentEdit().selected]];zoom=clamp(zoom+.25,1,2.5);}if(action==='out')zoom=clamp(zoom-.25,1,2.5);if(action==='left')pan=clamp(pan-5,-35,35);if(action==='right')pan=clamp(pan+5,-35,35);updateView();}));
    listen($('[data-action="align"]'),'click',alignToTarget);
    listen($('[data-action="primary"]'),'click',primary);
    listen($('[data-action="restart"]'),'click',()=>chooseTask(taskIndex));
    listen(svg,'pointerdown',beginDrag);listen(svg,'pointermove',moveDrag);listen(svg,'pointerup',finishDrag);listen(svg,'pointercancel',()=>{hand=null;cancelDrag();});listen(svg,'pointerleave',()=>{if(!drag){hand=null;renderSvg();}});listen(svg,'lostpointercapture',()=>{if(drag)cancelDrag();});listen(container,'keydown',keyboard);
    listen(video,'timeupdate',()=>{if(phase==='playing'&&currentEdit()&&video.currentTime>=currentEdit().pauseTime)pauseForEdit();else if(phase==='playing')renderStatus();});
    listen(video,'seeking',()=>{if(isEditing()){video.pause();const pauseTime=currentEdit().pauseTime;if(Math.abs(video.currentTime-pauseTime)>.002){allowedSeek=pauseTime;video.currentTime=pauseTime;}return;}if(allowedSeek!==null)return;if(phase==='playing'&&currentEdit()&&video.currentTime>currentEdit().pauseTime)pauseForEdit();});
    listen(video,'seeked',()=>{if(isEditing()&&allowedSeek!==null&&Math.abs(video.currentTime-currentEdit().pauseTime)<.02)allowedSeek=null;});
    listen(video,'play',()=>{if(isEditing()||phase==='ready'||phase==='complete'||phase==='paused')video.pause();});
    listen(video,'ended',()=>{if(phase!=='playing')return;if(currentEdit())pauseForEdit();else{clearWatcher();phase='complete';render();announce('Recorded task complete.');}});
    listen(video,'error',()=>{if(['playing','paused','editing','matched'].includes(phase))failure('The recording could not be played. Choose Start video to retry.');});
    listen(doc,'visibilitychange',()=>{if(doc.hidden)pausePlayback();});
    listen(doc,'arise:pause-media',pausePlayback);
    const visibilityObserver=win.IntersectionObserver?new win.IntersectionObserver(entries=>{if(!entries[0].isIntersecting)pausePlayback();},{threshold:0}):null;visibilityObserver?.observe(container);
    const resizeObserver=win.ResizeObserver?new win.ResizeObserver(()=>renderSvg()):null;resizeObserver?.observe(container);
    const ready=(async()=>{
      try {
        const data=options.scenes||await (async()=>{const response=await win.fetch(options.scenesUrl||'data/real-robot-scenes.json',{signal:abort.signal});if(!response.ok)throw Error('Recorded task data could not be loaded.');return response.json();})();
        if(destroyed)return false;tasks=validateScenes(clone(data)).tasks;
        $('.rr-task-tabs').innerHTML=tasks.map((task,i)=>`<button type="button" role="tab" id="${uid}-task-${i}" aria-selected="${i===0}" tabindex="${i===0?0:-1}" data-task="${escape(task.id)}">${escape(task.title)}</button>`).join('');
        $$('.rr-task-tabs button').forEach((b,i)=>listen(b,'click',()=>chooseTask(i)));
        listen($('.rr-task-tabs'),'keydown',event=>{const buttons=$$('.rr-task-tabs button'),i=buttons.indexOf(doc.activeElement);if(i<0)return;let j;if(event.key==='ArrowRight')j=(i+1)%buttons.length;else if(event.key==='ArrowLeft')j=(i+buttons.length-1)%buttons.length;else if(event.key==='Home')j=0;else if(event.key==='End')j=buttons.length-1;else return;event.preventDefault();buttons[j].focus();buttons[j].click();});
        chooseTask(0);return true;
      }catch(error){if(!destroyed&&error.name!=='AbortError'){phase='error';failedMessage='Recorded tasks could not be loaded. Reload the page to try again.';render();$('[data-action="primary"]').disabled=true;}return false;}
    })();
    const api={ready,pausePlayback,restart:()=>{if(tasks.length)chooseTask(taskIndex);},getState:()=>clone({phase,task:currentTask()?.id,editIndex,selectionMethod:usesMap()?'magnified-map':'endpoint',selected:currentEdit()?.selected,operation,points,mapPoints:usesMap()?proxyPoints():null,orientation,axis,axisGuidance:axisGuidance(),matched,touched,zoom,pan,zoomFocus,viewOffset:viewOffset(),videoTime:video.currentTime}),destroy(){if(destroyed)return;cancelAsync();destroyed=true;decodedFrames.clear();abort.abort();resizeObserver?.disconnect();visibilityObserver?.disconnect();video.removeAttribute('src');video.load();container.replaceChildren();container.classList.remove('real-robot-demo');delete container.dataset.phase;delete container.dataset.operation;instances.delete(container);}};
    instances.set(container,api);return api;
  }
  mountRealRobotDemo.validateScenes=validateScenes;
  if(typeof module!=='undefined'&&module.exports)module.exports=mountRealRobotDemo;
  else global.mountRealRobotDemo=mountRealRobotDemo;
})(typeof window!=='undefined'?window:globalThis);
