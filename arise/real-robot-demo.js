/* Recorded robot footage with a frame-aligned 2D matching exercise.
 * No robot connection; playback and target matching do not measure control quality.
 */
(function (global) {
  'use strict';
  const W = 960, H = 540;
  const instances = new WeakMap();
  let serial = 0;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const radians = d => d * Math.PI / 180;
  const angleDiff = (a, b) => ((a - b + 540) % 360 + 360) % 360 - 180;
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
        if (!Array.isArray(base) || base.length < 2 || !Array.isArray(target) || base.length !== target.length || edit.selected !== base.length - 1 || !Number.isInteger(edit.anchor) || edit.anchor < 0 || edit.anchor >= edit.selected) throw Error('Invalid endpoint trajectory.');
        if (![...base, ...target].every(p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) throw Error('Invalid frame coordinates.');
        if (![edit.pauseTime, edit.resumeTime, edit.baseAngle, edit.targetAngle].every(Number.isFinite) || edit.pauseTime < 0 || edit.pauseTime <= previousResume || edit.resumeTime <= edit.pauseTime || (task.duration && edit.resumeTime >= task.duration)) throw Error('Invalid edit timing.');
        if (!safePath(edit.pauseFrame) || !safePath(edit.targetFrame)) throw Error('Missing recorded edit frame.');
        if (!(edit.tolerances?.position > 0 && edit.tolerances.position < .2 && edit.tolerances?.angle > 0 && edit.tolerances.angle <= 30)) throw Error('Invalid matching tolerance.');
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
    const uid = `rr-${++serial}`, abort = new win.AbortController();
    let tasks = [], taskIndex = 0, editIndex = 0, phase = 'loading', operation = 'position';
    let points = [], angle = 0, matched = { position: false, orientation: false };
    let touched = { position: false, orientation: false }, zoom = 1, pan = 0, drag = null, hand = null;
    let epoch = 0, timer = 0, frameCallback = 0, allowedSeek = null, destroyed = false;
    let waiting = new Set(), failedMessage = '';
    container.classList.add('real-robot-demo');
    container.innerHTML = `
      <div class="rr-task-tabs" role="tablist" aria-label="Recorded robot task"></div>
      <div class="rr-layout">
        <div class="rr-player">
          <div class="rr-stage">
            <div class="rr-world"><video class="rr-video" muted playsinline preload="none" disablepictureinpicture disableremoteplayback tabindex="-1" aria-label="Recorded robot task"></video><img class="rr-pause-frame" alt="Recorded frame at the start of human editing" hidden><svg class="rr-canvas" viewBox="0 0 960 540" role="group" tabindex="0" aria-label="Edit the selected trajectory endpoint" aria-describedby="${uid}-hint ${uid}-keys" hidden></svg></div>
            <div class="rr-view-controls" aria-label="View controls"><div role="group" aria-label="Pan view"><span>Pan</span><button type="button" data-view="left" aria-label="Pan view left">←</button><button type="button" data-view="right" aria-label="Pan view right">→</button></div><div role="group" aria-label="Zoom view"><span>Zoom</span><button type="button" data-view="out" aria-label="Zoom out">−</button><button type="button" data-view="in" aria-label="Zoom toward trajectory">+</button></div></div>
            <div class="rr-prompt" role="status" aria-live="polite">Loading recorded tasks…</div>
          </div>
          <div class="rr-controls"><div class="rr-operations" role="group" aria-label="Edit operation"><button type="button" data-operation="position" aria-pressed="true">Position</button><button type="button" data-operation="orientation" aria-pressed="false">Orientation</button></div><div class="rr-play-controls"><button type="button" data-action="restart">Restart</button><button type="button" class="rr-primary" data-action="primary" disabled>Start video</button></div></div>
          <p class="rr-hint" id="${uid}-hint"></p>
        </div>
        <aside class="rr-reference" aria-label="Editing target"><h4>Match the recorded edit</h4><p class="rr-edit-number"></p><div class="rr-target-image"><img alt="Recorded result after the human edit" loading="lazy"><span>Recorded result</span></div><ol class="rr-checklist"><li data-match="position"><span class="rr-check-icon" aria-hidden="true">1</span><div><strong>Position</strong><span class="rr-match-detail">Move to the dashed target</span></div></li><li data-match="orientation"><span class="rr-check-icon" aria-hidden="true">2</span><div><strong>Orientation</strong><span class="rr-match-detail">Align the gripper</span></div></li></ol><p class="rr-source-note"></p></aside>
      </div>
      <div class="rr-footer"><p>Recorded replay + a 2D matching exercise. Your edits do not control a real robot.</p><details><summary>Keyboard controls</summary><p id="${uid}-keys">Focus the trajectory. Arrow keys move the endpoint in Position mode or rotate it in Orientation mode; hold Shift for a larger change. Escape cancels a drag. Match both targets, then choose Resume action.</p></details></div>
      <p class="rr-sr-only" data-announcement role="status" aria-live="polite"></p>`;
    const $ = s => container.querySelector(s), $$ = s => [...container.querySelectorAll(s)];
    const video = $('.rr-video'), svg = $('.rr-canvas'), frame = $('.rr-pause-frame');
    const listen = (el, type, fn) => el.addEventListener(type, fn, {signal: abort.signal});
    const currentTask = () => tasks[taskIndex];
    const currentEdit = () => currentTask()?.edits[editIndex];
    const isEditing = () => phase === 'editing' || phase === 'matched';
    const announce = s => { $('[data-announcement]').textContent = s; };
    const clearWatcher = () => {
      win.clearTimeout(timer); timer = 0;
      if (frameCallback && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameCallback);
      frameCallback = 0;
    };
    function cancelAsync() {
      epoch++; clearWatcher();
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
    function screenScale() { return clamp(720 / Math.max(240, svg.getBoundingClientRect().width), .7, 2.6); }
    function renderGlyph(x, y, degrees, scale, ghost) {
      if (win.ARISEGlyphs?.gripperSVG) return win.ARISEGlyphs.gripperSVG({x,y,angle:radians(degrees),scale:.5*scale,opacity:ghost?.7:1,ghost});
      return `<g transform="translate(${x} ${y}) rotate(${degrees}) scale(${scale})" class="rr-gripper ${ghost?'rr-gripper-target':''}"><path d="M-10 -34H10V-17L6 -3M-10 -34V-17L-6 -3M0 -46V-34"/></g>`;
    }
    function svgPoint(p) { return {x:p[0]*W,y:p[1]*H}; }
    function path(points) { return points.map((p,i)=>`${i?'L':'M'}${p[0]*W} ${p[1]*H}`).join(' '); }
    function handle() {
      const p = svgPoint(points[currentEdit().selected]);
      const radius = 50 * screenScale();
      return {x:p.x+radius*Math.cos(radians(angle)), y:p.y+radius*Math.sin(radians(angle)),radius};
    }
    function renderSvg() {
      if (phase!=='editing' || !points.length) { svg.innerHTML = ''; return; }
      const edit = currentEdit(), selected = edit.selected, p = svgPoint(points[selected]), target = svgPoint(edit.targetWaypoints[selected]), scale = screenScale();
      let content = `<title>Selected endpoint and recorded target</title><desc>Clay is your correction; the dashed olive target is projected into this paused frame. The preceding executed waypoints stay fixed.</desc><path class="rr-target-path" d="${path(edit.targetWaypoints)}"/><path class="rr-base-path" d="${path(edit.baseWaypoints)}"/><path class="rr-edited-path" d="${path(points.slice(edit.anchor))}"/><path class="rr-prefix-path" d="${path(points.slice(0,edit.anchor+1))}"/>`;
      points.forEach((v,i)=>{const a=svgPoint(v);content+=`<circle class="rr-waypoint ${i<=edit.anchor?'rr-fixed':''}" cx="${a.x}" cy="${a.y}" r="${(i===selected?7:3.5)*scale}"/>`;});
      content += `<circle class="rr-target-ring" cx="${target.x}" cy="${target.y}" r="${15*scale}"/>${renderGlyph(target.x,target.y,edit.targetAngle,scale,true)}${renderGlyph(p.x,p.y,angle,scale,false)}<circle class="rr-selected-ring" cx="${p.x}" cy="${p.y}" r="${12*scale}"/>`;
      if (operation==='orientation' && !matched.orientation) {
        const h=handle();content+=`<circle class="rr-rotation-ring" cx="${p.x}" cy="${p.y}" r="${h.radius}"/><line class="rr-rotation-arm" x1="${p.x}" y1="${p.y}" x2="${h.x}" y2="${h.y}"/><circle data-rotation-handle class="rr-rotation-handle" cx="${h.x}" cy="${h.y}" r="${9*scale}"/>`;
      }
      if(hand&&phase==='editing'&&win.ARISEGlyphs?.handSVG)content+=`<g pointer-events="none">${win.ARISEGlyphs.handSVG({x:hand.x,y:hand.y,scale:.75*scale,pinching:!!drag,opacity:.94})}</g>`;
      svg.style.cursor=win.ARISEGlyphs?.handSVG?'none':'grab';
      svg.innerHTML=content;
      svg.setAttribute('aria-label',`${operation==='position'?'Move':'Rotate'} the automatically selected endpoint. ${matched[operation]?'This target is matched.':'Use arrow keys or drag to match the dashed target.'}`);
    }
    function updateView() {
      const e=currentEdit();const center=(phase==='matched'?e?.recordedTargetWaypoints?.[e.selected]:null)||e?.targetWaypoints[e.selected]||[.5,.5];
      $('.rr-world').style.transformOrigin=`${center[0]*100}% ${center[1]*100}%`;
      $('.rr-world').style.transform=isEditing()?`translateX(${pan}%) scale(${zoom})`:'none';
      $('.rr-view-controls').hidden=!isEditing();
      $('[data-view="in"]').disabled=!isEditing()||zoom>=2.5;
      $('[data-view="out"]').disabled=!isEditing()||zoom<=1;
      $('[data-view="left"]').disabled=!isEditing()||pan<=-35;
      $('[data-view="right"]').disabled=!isEditing()||pan>=35;
      renderSvg();
    }
    function render() {
      if (destroyed) return;
      container.dataset.phase=phase;container.dataset.operation=operation;
      const task=currentTask(),edit=currentEdit(),editing=isEditing();
      $$('.rr-task-tabs button').forEach((b,i)=>{b.setAttribute('aria-selected',String(i===taskIndex));b.tabIndex=i===taskIndex?0:-1;});
      const prompts={loading:'Loading recorded tasks…',ready:'Start the recorded task',starting:'Loading video…',playing:'Watch the robot',paused:'Video paused',editing:'Edit trajectory',matched:'Both targets matched',resuming:'Resuming recorded execution…',complete:'Recorded task complete',error:failedMessage};
      $('.rr-prompt').textContent=prompts[phase];
      svg.toggleAttribute('hidden',phase!=='editing');frame.hidden=!editing;
      $('.rr-reference').hidden=!editing;
      $$('.rr-operations button').forEach(b=>{b.setAttribute('aria-pressed',String(operation===b.dataset.operation));b.disabled=!editing||matched[b.dataset.operation];});
      const primary=$('[data-action="primary"]');
      primary.textContent=phase==='ready'||phase==='error'?'Start video':phase==='matched'?'Resume action':phase==='complete'?'Replay task':phase==='paused'?'Continue video':phase==='playing'?'Pause video':phase==='editing'?'Match both targets':'Loading…';
      primary.disabled=['loading','starting','editing','resuming'].includes(phase);
      $('[data-action="restart"]').disabled=!tasks.length;
      $('.rr-edit-number').textContent=task?`Edit ${Math.min(editIndex+1,task.edits.length)} of ${task.edits.length} · Endpoint selected`:'';
      $$('.rr-checklist li').forEach(li=>{const key=li.dataset.match;li.classList.toggle('rr-done',matched[key]);li.querySelector('.rr-check-icon').textContent=matched[key]?'✓':key==='position'?'1':'2';let detail=key==='position'?'Move to the dashed target':'Align the gripper';if(edit&&points.length){if(key==='position'){const p=points[edit.selected],t=edit.targetWaypoints[edit.selected],directions=[];if(Math.abs(t[0]-p[0])>edit.tolerances.position*.6)directions.push(t[0]<p[0]?'left':'right');if(Math.abs(t[1]-p[1])>edit.tolerances.position*.6)directions.push(t[1]<p[1]?'up':'down');if(directions.length)detail='Move '+directions.join(' and ');}else detail=angleDiff(edit.targetAngle,angle)>=0?'Rotate clockwise':'Rotate counterclockwise';}li.querySelector('.rr-match-detail').textContent=matched[key]?'Matched':detail;});
      const hints={position:'Drag anywhere in the frame to move the selected endpoint onto the dashed target.',orientation:'Drag the round handle to rotate the gripper toward the dashed target, or drag left and right.'};
      $('.rr-hint').textContent=phase==='editing'?hints[operation]:phase==='matched'?'Both edits match. Resume the recording to see the robot continue.':phase==='ready'?'The video pauses automatically when it is time to edit.':phase==='complete'?'Replay this task or choose another recorded example.':phase==='error'?failedMessage:'The next recorded intervention will pause automatically.';
      $('.rr-source-note').textContent=phase==='matched'?'Recorded result after the intervention. Resume action continues the recorded robot execution.':'Dashed target: a 2D projection aligned to this paused frame. Matching the endpoint reveals the full recorded correction.';
      updateView();
    }
    function resetEditState() {
      const edit=currentEdit();
      points=edit?clone(edit.baseWaypoints):[];angle=edit?.baseAngle||0;
      matched={position:false,orientation:false};touched={position:false,orientation:false};operation='position';zoom=clamp(edit?.initialZoom||1,1,2.5);pan=0;hand=null;
    }
    function chooseTask(index) {
      cancelAsync();taskIndex=index;editIndex=0;resetEditState();phase='ready';failedMessage='';
      video.removeAttribute('src');video.load();video.poster=currentTask().poster||currentEdit().pauseFrame;
      video.setAttribute('aria-label',`${currentTask().title}: recorded robot execution`);
      frame.removeAttribute('src');$('.rr-target-image img').removeAttribute('src');render();
    }
    async function pauseForEdit() {
      if (phase!=='playing') return;
      clearWatcher();video.pause();const run=epoch;phase='editing';resetEditState();
      frame.src=currentEdit().pauseFrame;$('.rr-target-image img').src=currentEdit().targetFrame;render();
      announce(`Edit trajectory. ${currentTask().title}, edit ${editIndex+1}. Match position and orientation.`);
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
      cancelAsync();editIndex=0;resetEditState();const run=epoch;phase='starting';render();
      video.src=currentTask().video;video.preload='auto';const metadata=eventOnce('loadedmetadata');video.load();
      if(!await metadata){if(run===epoch)failure('The recording could not be loaded. Choose Start video to retry.');return;}
      if(run!==epoch||destroyed)return;
      await play(run);
    }
    async function resume() {
      if(phase!=='matched'||!matched.position||!matched.orientation)return;
      const resumeTime=currentEdit().resumeTime,run=epoch;phase='resuming';zoom=1;pan=0;render();
      if(!await seekTo(resumeTime,run)){if(run===epoch)failure('The recording could not resume. Restart the task to try again.');return;}
      if(run!==epoch||destroyed)return;
      editIndex++;await play(run);
    }
    function pausePlayback() {
      if(phase==='playing'){clearWatcher();video.pause();phase='paused';render();}
      else if(phase==='starting'){cancelAsync();phase='ready';render();}
      else if(phase==='resuming'){cancelAsync();phase='matched';render();}
    }
    function primary() {
      if(['ready','complete','error'].includes(phase))start();
      else if(phase==='matched')resume();
      else if(phase==='playing'){clearWatcher();video.pause();phase='paused';render();}
      else if(phase==='paused')play(epoch);
    }
    function checkMatch() {
      const edit=currentEdit();
      if(touched.position&&!matched.position&&Math.hypot(points[edit.selected][0]-edit.targetWaypoints[edit.selected][0],points[edit.selected][1]-edit.targetWaypoints[edit.selected][1])<=edit.tolerances.position){const selected=points[edit.selected],target=edit.targetWaypoints[edit.selected];movePosition(points,target[0]-selected[0],target[1]-selected[1]);matched.position=true;announce('Position matched.');}
      if(touched.orientation&&!matched.orientation&&Math.abs(angleDiff(angle,edit.targetAngle))<=edit.tolerances.angle){matched.orientation=true;angle=edit.targetAngle;announce('Orientation matched.');}
      if(matched.position&&matched.orientation){points=clone(edit.targetWaypoints);frame.src=edit.targetFrame;phase='matched';announce('Both targets matched. Resume action is now available.');}
      else if(matched[operation])operation=matched.position?'orientation':'position';
      render();
    }
    function movePosition(before,dx,dy) {
      const edit=currentEdit(),base=before;
      let factor=1;
      const weights=base.map((_,i)=>i<=edit.anchor?0:i===edit.selected?1:1-Math.exp(-2*(i-edit.anchor)/(edit.selected-edit.anchor)));
      base.forEach((p,i)=>{const x=dx*weights[i],y=dy*weights[i];if(x>0)factor=Math.min(factor,(1-p[0])/x);if(x<0)factor=Math.min(factor,-p[0]/x);if(y>0)factor=Math.min(factor,(1-p[1])/y);if(y<0)factor=Math.min(factor,-p[1]/y);});
      points=base.map((p,i)=>[p[0]+dx*weights[i]*factor,p[1]+dy*weights[i]*factor]);
    }
    function localPoint(event) {return new win.DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());}
    function beginDrag(event) {
      if(event.button!==0||phase!=='editing'||matched[operation]||drag)return;
      const p=localPoint(event),center=svgPoint(points[currentEdit().selected]),h=handle();
      drag={id:event.pointerId,start:p,before:clone(points),angle,operation,polar:operation==='orientation'&&Math.hypot(p.x-h.x,p.y-h.y)<25*screenScale(),startPolar:Math.atan2(p.y-center.y,p.x-center.x),center,changed:false};
      hand=p;renderSvg();svg.setPointerCapture(event.pointerId);svg.focus({preventScroll:true});event.preventDefault();
    }
    function moveDrag(event) {
      if(phase!=='editing')return;
      const p=localPoint(event);hand=p;
      if(!drag){renderSvg();return;}
      if(event.pointerId!==drag.id)return;
      if(drag.operation==='position')movePosition(drag.before,(p.x-drag.start.x)/W,(p.y-drag.start.y)/H);
      else angle=drag.angle+(drag.polar?angleDiff((Math.atan2(p.y-drag.center.y,p.x-drag.center.x)-drag.startPolar)*180/Math.PI,0):(p.x-drag.start.x)*.5);
      if(drag.operation==='position'){if(Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>.5)drag.changed=true;}else if(Math.abs(angleDiff(angle,drag.angle))>.1)drag.changed=true;
      renderSvg();event.preventDefault();
    }
    function finishDrag(event) {
      if(!drag||event.pointerId!==drag.id)return;
      const d=drag;drag=null;if(event.pointerType==='touch')hand=null;
      if(d.changed)touched[d.operation]=true;
      if(svg.hasPointerCapture(d.id))svg.releasePointerCapture(d.id);
      checkMatch();
    }
    function cancelDrag() {
      if(!drag)return;const d=drag;drag=null;points=d.before;angle=d.angle;
      if(svg.hasPointerCapture(d.id))svg.releasePointerCapture(d.id);renderSvg();
    }
    function keyboard(event) {
      if(event.key==='Escape'&&drag){event.preventDefault();cancelDrag();return;}
      if(event.target!==svg||phase!=='editing'||matched[operation]||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();
      const sign=['ArrowLeft','ArrowUp'].includes(event.key)?-1:1;
      if(operation==='position'){
        const step=(event.shiftKey?.02:.004)/zoom;movePosition(points,event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0);
      }else angle+=sign*(event.shiftKey?10:2);
      touched[operation]=true;checkMatch();
    }
    $$('.rr-operations button').forEach(b=>listen(b,'click',()=>{cancelDrag();operation=b.dataset.operation;render();svg.focus({preventScroll:true});}));
    $$('[data-view]').forEach(b=>listen(b,'click',()=>{cancelDrag();const action=b.dataset.view;if(action==='in')zoom=clamp(zoom+.25,1,2.5);if(action==='out')zoom=clamp(zoom-.25,1,2.5);if(action==='left')pan=clamp(pan-5,-35,35);if(action==='right')pan=clamp(pan+5,-35,35);updateView();}));
    listen($('[data-action="primary"]'),'click',primary);
    listen($('[data-action="restart"]'),'click',()=>chooseTask(taskIndex));
    listen(svg,'pointerdown',beginDrag);listen(svg,'pointermove',moveDrag);listen(svg,'pointerup',finishDrag);listen(svg,'pointercancel',()=>{hand=null;cancelDrag();});listen(svg,'pointerleave',()=>{if(!drag){hand=null;renderSvg();}});listen(svg,'lostpointercapture',()=>{if(drag)cancelDrag();});listen(container,'keydown',keyboard);
    listen(video,'timeupdate',()=>{if(phase==='playing'&&currentEdit()&&video.currentTime>=currentEdit().pauseTime)pauseForEdit();});
    listen(video,'seeking',()=>{if(allowedSeek!==null)return;if(isEditing()){video.pause();allowedSeek=currentEdit().pauseTime;video.currentTime=allowedSeek;}else if(phase==='playing'&&currentEdit()&&video.currentTime>currentEdit().pauseTime)pauseForEdit();});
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
    const api={ready,pausePlayback,restart:()=>{if(tasks.length)chooseTask(taskIndex);},getState:()=>clone({phase,task:currentTask()?.id,editIndex,operation,points,angle,matched,touched,zoom,pan,videoTime:video.currentTime}),destroy(){if(destroyed)return;cancelAsync();destroyed=true;abort.abort();resizeObserver?.disconnect();visibilityObserver?.disconnect();video.removeAttribute('src');video.load();container.replaceChildren();container.classList.remove('real-robot-demo');delete container.dataset.phase;delete container.dataset.operation;instances.delete(container);}};
    instances.set(container,api);return api;
  }
  mountRealRobotDemo.validateScenes=validateScenes;
  if(typeof module!=='undefined'&&module.exports)module.exports=mountRealRobotDemo;
  else global.mountRealRobotDemo=mountRealRobotDemo;
})(typeof window!=='undefined'?window:globalThis);
