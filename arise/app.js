'use strict';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
const film = $('#film-dialog');
const videos = $$('video');
const visibleVideos = new Set();
const userPaused = new WeakSet();
const internalPause = new WeakSet();
const VIDEO_DIR = 'assets/video/20261201/';
const IMAGE_DIR = 'assets/images/20261201/';

function pauseMedia(video) {
  if (video.paused) return;
  internalPause.add(video);
  video.pause();
  setTimeout(() => internalPause.delete(video), 0);
}
function ensureMedia(video) {
  if (video.getAttribute('src')) return;
  let src = video.dataset.src;
  if (!src) return;
  if (video.id === 'hero-video' && (matchMedia('(max-width: 720px)').matches || navigator.connection?.saveData)) src = VIDEO_DIR + 'hero-720.mp4';
  video.src = src;
  video.preload = 'metadata';
  video.load();
}
async function playMedia(video) {
  ensureMedia(video);
  try {
    await video.play();
    if (document.hidden || (film.open && video !== $('#full-video')) || (video !== $('#full-video') && video.getBoundingClientRect().bottom <= 0)) pauseMedia(video);
  } catch (error) {
    // A blocked autoplay or cancelled source change leaves native controls available.
  }
}
function resumeVisible() {
  if (document.hidden || film.open || motionPreference.matches) return;
  visibleVideos.forEach(video => {
    if (video.hasAttribute('data-autoplay') && !userPaused.has(video)) playMedia(video);
  });
}
const mediaObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const video = entry.target;
    if (entry.isIntersecting) {
      visibleVideos.add(video);
      if (!motionPreference.matches && !video.hasAttribute('data-manual-load')) ensureMedia(video);
      if (video.hasAttribute('data-autoplay') && !motionPreference.matches && !film.open && !userPaused.has(video) && !document.hidden) playMedia(video);
    } else {
      visibleVideos.delete(video);
      pauseMedia(video);
    }
  }
}, { threshold: .18 });
videos.filter(video => video.id !== 'full-video').forEach(video => mediaObserver.observe(video));
videos.forEach(video => {
  video.addEventListener('pointerdown', () => ensureMedia(video), { passive: true });
  video.addEventListener('keydown', () => ensureMedia(video));
  video.addEventListener('pause', () => {
    if (!internalPause.has(video) && visibleVideos.has(video) && !film.open && !video.ended) userPaused.add(video);
  });
  video.addEventListener('play', () => userPaused.delete(video));
  video.addEventListener('error', () => {
    if (!video.getAttribute('src') || video.parentElement.querySelector('.media-error')) return;
    const notice = document.createElement('p');
    notice.className = 'media-error';
    notice.textContent = 'This video could not be loaded. Reload the page to try again.';
    video.insertAdjacentElement('afterend', notice);
  });
});
document.addEventListener('visibilitychange', () => document.hidden ? videos.forEach(pauseMedia) : resumeVisible());
motionPreference.addEventListener('change', () => {
  if (motionPreference.matches) videos.forEach(pauseMedia);
  else resumeVisible();
});
$$('[data-toggle]').forEach(button => {
  const video = document.getElementById(button.dataset.toggle);
  button.addEventListener('click', () => {
    if (video.paused) { userPaused.delete(video); playMedia(video); }
    else { userPaused.add(video); pauseMedia(video); }
  });
  function sync() {
    button.textContent = video.paused ? 'Play teaser' : 'Pause teaser';
    button.setAttribute('aria-label', button.textContent);
  }
  video.addEventListener('play', sync);
  video.addEventListener('pause', sync);
  sync();
});

function selectTab(button, selector) {
  $$(selector).forEach(tab => {
    const active = tab === button;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
}
$$('[role="tablist"]').forEach(list => list.addEventListener('keydown', event => {
  const tabs = $$('[role="tab"]', list);
  const index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  let next;
  if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
  else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = tabs.length - 1;
  else return;
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}));
function setMedia(video, file, description, shouldPlay = true) {
  pauseMedia(video);
  userPaused.delete(video);
  video.removeAttribute('src');
  video.dataset.src = VIDEO_DIR + file + '.mp4';
  video.poster = IMAGE_DIR + file + '.webp';
  video.setAttribute('aria-label', description);
  video.load();
  video.parentElement.querySelector('.media-error')?.remove();
  ensureMedia(video);
  if (shouldPlay && !motionPreference.matches) playMedia(video);
}
const methodContent = {
  preview: { caption: 'A calibrated overlay places the policy’s proposed end-effector trajectory in the physical workspace. Position, orientation, and gripper opening remain visible before execution.', alt: 'Spatial calibration and visualization of a policy-generated action trajectory' },
  selection: { caption: 'Fingertip contact selects a nearby waypoint; automatic endpoint selection reaches the final waypoint from a distance; a magnified map supports fine adjustments to intermediate waypoints. Anchored interpolation propagates the edit while preserving the executed prefix.', alt: 'Anchored trajectory editing and the three waypoint selection methods' },
  interaction: { caption: 'Robot execution and inference pause during editing. Confirmation executes the corrected suffix before policy inference resumes. The examples show Manage Table, Cable Routing, and Hang Chinese Knot.', alt: 'Pause, edit, and resume execution across three real-robot tasks' }
};
$$('.media-tabs [data-step]').forEach(button => button.addEventListener('click', () => {
  selectTab(button, '.media-tabs [data-step]');
  const key = button.dataset.step;
  $('#method-panel').setAttribute('aria-labelledby', button.id);
  $('#method-caption').textContent = methodContent[key].caption;
  setMedia($('#method-video'), key, methodContent[key].alt);
}));

const taskContent = {
  manage_table: { title: 'Manage Table', episodes: 30 },
  cable_routing: { title: 'Cable Routing', episodes: 30 },
  hang_chinese_knot: { title: 'Hang Chinese Knot', episodes: 20 }
};
const methodColors = { 'Base Policy': '#8c9599', 'HG-DAgger': '#377eb8', Sirius: '#d97732', 'ARISE + Residual': '#8654a2', 'ARISE + FT': '#008675' };
let resultData = null, currentTask = 'manage_table', currentRound = '2';
function renderResults() {
  if (!resultData) return;
  const task = resultData[currentTask], meta = taskContent[currentTask];
  const names = ['Base Policy', 'HG-DAgger', 'Sirius', 'ARISE + Residual', 'ARISE + FT'];
  const rows = names.map(method => ({ method, ...task.methods[method][method === 'Base Policy' ? '0' : currentRound] }));
  $('#success-chart').innerHTML = rows.map(row => `<div class="bar-row"><div class="bar-label"><span>${row.method}</span><span>${row.percent.toFixed(1)}%</span></div><div class="bar-track"><div class="bar-fill" style="--value:${row.percent}%;--bar-color:${methodColors[row.method]}"></div></div></div>`).join('');
  $('#success-chart').setAttribute('aria-label', `${meta.title}, round ${currentRound}. ${rows.map(row => `${row.method}: ${row.percent.toFixed(1)} percent`).join('. ')}`);
  $('#counts-body').innerHTML = rows.map(row => `<tr><th scope="row">${row.method}</th><td>${row.successes} / ${task.rollouts}</td></tr>`).join('');
  $('#counts-caption').textContent = `${meta.title} \u00b7 round ${currentRound}`;
  const ft = task.methods['ARISE + FT'][currentRound];
  const baseline = Math.max(task.methods['HG-DAgger'][currentRound].successes, task.methods.Sirius[currentRound].successes);
  const improvement = ((ft.successes - baseline) / task.rollouts * 100).toFixed(1);
  $('#chart-takeaway').innerHTML = `<strong>+${improvement} percentage points</strong> with ARISE + FT over the strongest takeover baseline in round ${currentRound}.`;
  $('#chart-note').textContent = `${task.rollouts} evaluation rollouts per method and round; ${meta.episodes} intervention episodes per update round. Base-policy results precede adaptation.`;
}
$$('.results-details [data-task]').forEach(button => button.addEventListener('click', () => {
  currentTask = button.dataset.task;
  selectTab(button, '.results-details [data-task]');
  $('#task-panel').setAttribute('aria-labelledby', button.id);
  renderResults();
}));
$$('[data-round]').forEach(button => button.addEventListener('click', () => {
  currentRound = button.dataset.round;
  $$('[data-round]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  renderResults();
}));
fetch('data/results.json').then(response => {
  if (!response.ok) throw Error('Results unavailable');
  return response.json();
}).then(data => { resultData = data; renderResults(); }).catch(() => {
  $('#success-chart').textContent = 'Results could not be loaded. Please refresh the page or see Figure 6 in the paper.';
});

const comparisonContent = {
  recovery: 'Representative rollouts compare the base policy with ARISE + FT and ARISE + Residual after two update rounds.',
  baselines: 'Representative rollouts compare takeover-based HG-DAgger and Sirius with ARISE-adapted policies after two update rounds.'
};
$$('[data-comparison]').forEach(button => button.addEventListener('click', () => {
  $$('[data-comparison]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  const key = button.dataset.comparison;
  $('#comparison-caption').textContent = comparisonContent[key];
  setMedia($('#comparison-video'), key, comparisonContent[key]);
}));
const behaviorContent = {
  'one-pass': 'After one adaptation round, ARISE + FT has a higher one-pass rate than HG-DAgger across the three tasks: a larger fraction of successful rollouts finish without a failed attempt and retry. This measure uses a separate cohort of successful rollouts.',
  smoothness: 'On Manage Table, ARISE + FT shows smoother autonomous motion than HG-DAgger in an evaluation of 15 successful rollouts per method. Translational RMS jerk, Log-DJ, and SPARC improve; angular RMS jerk is essentially unchanged.',
  retention: 'Hang Chinese Knot rollouts compare the base policy with ARISE + FT and HG-DAgger after one update round. They qualitatively illustrate the retention of useful approach motion.'
};
$$('[data-behavior]').forEach(button => button.addEventListener('click', () => {
  selectTab(button, '[data-behavior]');
  const key = button.dataset.behavior;
  $('#behavior-panel').setAttribute('aria-labelledby', button.id);
  $('#behavior-caption').textContent = behaviorContent[key];
  setMedia($('#behavior-video'), key, behaviorContent[key]);
}));
$$('[data-replay]').forEach(button => button.addEventListener('click', () => {
  const video = document.getElementById(button.dataset.replay);
  ensureMedia(video);
  video.currentTime = 0;
  playMedia(video);
}));

const learningVideo = $('#learning-video');
const learningToggle = $('#learning-demo-toggle');
function playLearningDemo() {
  videos.filter(video => video !== learningVideo).forEach(pauseMedia);
  document.dispatchEvent(new CustomEvent('arise:pause-media'));
  ensureMedia(learningVideo);
  learningVideo.currentTime = 0;
  userPaused.delete(learningVideo);
  playMedia(learningVideo);
}
learningToggle.addEventListener('click', () => {
  const showDemo = learningVideo.hidden;
  learningVideo.hidden = !showDemo;
  $('#learning-static').hidden = showDemo;
  $('#learning-demo-replay').hidden = !showDemo;
  learningToggle.setAttribute('aria-expanded', String(showDemo));
  $('[data-label]', learningToggle).textContent = showDemo ? 'Show figure' : 'Watch demo';
  if (showDemo) playLearningDemo();
  else pauseMedia(learningVideo);
});
$('#learning-demo-replay').addEventListener('click', playLearningDemo);

let filmOpener = null;
$$('[data-open-film]').forEach(button => button.addEventListener('click', () => {
  filmOpener = button;
  videos.forEach(pauseMedia);
  document.dispatchEvent(new CustomEvent('arise:pause-media'));
  film.showModal();
  document.body.style.overflow = 'hidden';
  playMedia($('#full-video'));
}));
$('#close-film').addEventListener('click', () => film.close());
film.addEventListener('close', () => {
  pauseMedia($('#full-video'));
  document.body.style.overflow = '';
  filmOpener?.focus({ preventScroll: true });
  resumeVisible();
});
film.addEventListener('click', event => {
  const rect = film.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) film.close();
});
const sectionObserver = new IntersectionObserver(entries => entries.forEach(entry => {
  if (entry.isIntersecting) $$('.site-header nav a').forEach(link => link.classList.toggle('active', link.hash === '#' + entry.target.id));
}), { rootMargin: '-10% 0px -65% 0px' });
$$('#overview,#method,#interactive,#learning,#results,#paper').forEach(section => sectionObserver.observe(section));
if (typeof window.mountTrajectoryDemo === 'function') window.ariseTrajectoryDemo = window.mountTrajectoryDemo($('#trajectory-demo'));

if (typeof window.mountRealRobotDemo === 'function') window.ariseRealRobotDemo = window.mountRealRobotDemo($('#real-robot-demo'), { scenesUrl: 'data/real-robot-scenes.json' });
