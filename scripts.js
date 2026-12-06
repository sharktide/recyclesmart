'use strict';
const $ = id => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d');
const input = $('fileInput'), drop = $('drop-area'), target = $('objectSelect');
const detectionURL = 'https://sharktide-yolo-server.hf.space/detect';
const predictionURL = 'https://sharktide-recycleai-api.hf.space/predict';
const maxBytes = 15 * 1024 * 1024;
let file = null, image = null, boxes = [], stream = null, version = 0, cameraVersion = 0, controller = null;
function status(message) { $('demoStatus').textContent = message; }
function sync() {
  const busy = controller !== null;
  $('detectButton').disabled = !image || busy;
  $('predictButton').disabled = !image || busy;
  target.disabled = !image || busy;
  $('clearSelectorButton').disabled = !file && !image && $('webcamContainer').hidden;
  $('spinner').hidden = !busy;
}
function cancelRequest() { controller?.abort(); controller = null; }
function resetResult() { $('prediction').textContent = 'No result yet.'; }
function resetBoxes() {
  boxes = [];
  target.replaceChildren(new Option('Whole image', ''));
}
function draw() {
  if (!image) return;
  const scale = Math.min(1, 900 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const sx = canvas.width / image.naturalWidth, sy = canvas.height / image.naturalHeight;
  boxes.forEach((box, index) => {
    const [x1,y1,x2,y2] = box.coords;
    const active = target.value === String(index);
    ctx.strokeStyle = active ? '#dceca5' : '#ffffff';
    ctx.fillStyle = active ? 'rgba(112,155,76,.28)' : 'rgba(255,255,255,.06)';
    ctx.lineWidth = active ? 4 : 2;
    ctx.fillRect(x1*sx,y1*sy,(x2-x1)*sx,(y2-y1)*sy);
    ctx.strokeRect(x1*sx,y1*sy,(x2-x1)*sx,(y2-y1)*sy);
  });
  canvas.hidden = false;
}
function closeCamera() {
  cameraVersion++;
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  $('webcamContainer').replaceChildren();
  $('webcamContainer').hidden = true;
  $('takePictureButton').hidden = true;
  $('takePictureButton').disabled = true;
  $('switchToFile').hidden = true;
  $('switchToWebcam').hidden = false;
  drop.hidden = false;
  sync();
}
function clear() {
  version++; cancelRequest(); closeCamera(); input.value = '';
  file = image = null; resetBoxes(); resetResult(); canvas.hidden = true;
  $('fileStatus').textContent = ''; status(''); sync();
}
async function selectFile(next) {
  if (!next) return;
  if (!next.type.startsWith('image/') || next.size > maxBytes || !next.size) {
    status('Choose a non-empty image file up to 15 MB.'); return;
  }
  const current = ++version;
  cancelRequest(); closeCamera();
  file = next; image = null; canvas.hidden = true; resetBoxes(); resetResult(); sync();
  $('fileStatus').textContent = next.name;
  status('Opening image…');
  const url = URL.createObjectURL(next);
  try {
    const decoded = new Image();
    decoded.src = url;
    await decoded.decode();
    if (current !== version) return;
    image = decoded; draw(); status('Image ready. Choose detection or classification.');
  } catch {
    if (current === version) { file = null; input.value = ''; $('fileStatus').textContent = ''; status('This image could not be opened. Try a JPEG, PNG or WebP file.'); }
  } finally { URL.revokeObjectURL(url); sync(); }
}
async function post(url, blob, signal) {
  const form = new FormData();
  form.append('file', blob);
  const response = await fetch(url, { method:'POST', body:form, signal });
  if (!response.ok) throw new Error('Inference request failed.');
  return response.json();
}
async function run(task, message) {
  if (!image || controller) return;
  const current = version;
  const request = new AbortController();
  controller = request;
  const timer = setTimeout(() => request.abort(), 90000);
  sync(); status(message);
  try {
    await task(request.signal, () => current === version && controller === request && !request.signal.aborted);
  } catch {
    if (current === version && controller === request) status(request.signal.aborted ? 'The request timed out. Please try again.' : 'The inference service could not complete the request. Please try again.');
  } finally {
    clearTimeout(timer);
    if (controller === request) { controller = null; sync(); }
  }
}
function validBoxes(detections) {
  if (!Array.isArray(detections)) throw new Error('Invalid detections');
  return detections.flatMap(item => {
    if (!item || !Array.isArray(item.box) || item.box.length !== 4 || !item.box.every(Number.isFinite)) return [];
    const [x1,y1,x2,y2] = item.box.map((value,index) => Math.max(0,Math.min(value,index%2 ? image.naturalHeight : image.naturalWidth)));
    if (x2-x1 < 1 || y2-y1 < 1) return [];
    return [{coords:[x1,y1,x2,y2],label:typeof item.label === 'string' ? item.label : 'Object'}];
  });
}
$('detectButton').addEventListener('click', () => run(async (signal, active) => {
  const data = await post(detectionURL, file, signal);
  if (!active()) return;
  const detected = validBoxes(data.detections);
  resetBoxes(); resetResult(); boxes = detected;
  boxes.forEach((box,index) => target.add(new Option((index+1)+'. '+box.label,String(index))));
  draw();
  status(boxes.length ? boxes.length+' object(s) detected. Select a target using the menu or image.' : 'No objects detected. You can still classify the whole image.');
}, 'Detecting objects…'));
function selectedImage() {
  if (target.value === '') return Promise.resolve(file);
  const [x1,y1,x2,y2] = boxes[Number(target.value)].coords;
  const crop = document.createElement('canvas');
  crop.width = Math.max(1,Math.round(x2-x1)); crop.height = Math.max(1,Math.round(y2-y1));
  crop.getContext('2d').drawImage(image,x1,y1,x2-x1,y2-y1,0,0,crop.width,crop.height);
  return new Promise((resolve,reject) => crop.toBlob(blob => blob ? resolve(new File([blob],'crop.jpg',{type:'image/jpeg'})) : reject(new Error('Crop failed')),'image/jpeg',.92));
}
$('predictButton').addEventListener('click', () => {
  if (!image || controller) return;
  resetResult();
  run(async (signal,active) => {
    const blob = await selectedImage();
    if (!active()) return;
    const data = await post(predictionURL,blob,signal);
    if (!active()) return;
    if (typeof data.prediction !== 'string' || !data.prediction.trim()) throw new Error('Invalid prediction');
    $('prediction').textContent = data.prediction;
    status('Classification complete.');
  }, 'Classifying material…');
});
target.addEventListener('change', () => { resetResult(); draw(); });
canvas.addEventListener('click', event => {
  if (!image || controller) return;
  const bounds = canvas.getBoundingClientRect();
  const x = (event.clientX-bounds.left)*image.naturalWidth/bounds.width;
  const y = (event.clientY-bounds.top)*image.naturalHeight/bounds.height;
  const i = boxes.findIndex(({coords:[a,b,c,d]}) => x>=a && x<=c && y>=b && y<=d);
  target.value = i < 0 ? '' : String(i);
  resetResult(); draw();
});
input.addEventListener('change', () => { const next = input.files[0]; input.value = ''; selectFile(next); });
['dragenter','dragover','dragleave','drop'].forEach(name => drop.addEventListener(name,event => {
  event.preventDefault(); drop.classList.toggle('highlight',name==='dragenter'||name==='dragover');
  if (name==='drop') selectFile(event.dataTransfer.files[0]);
}));
$('clearSelectorButton').addEventListener('click',clear);
$('switchToFile').addEventListener('click',() => { closeCamera(); status(image ? 'Image ready.' : 'Choose an image to begin.'); });
$('switchToWebcam').addEventListener('click',async () => {
  if (!navigator.mediaDevices?.getUserMedia) { status('Camera access requires a supported browser and a secure connection.'); return; }
  clear();
  const current = ++cameraVersion;
  drop.hidden = true; $('webcamContainer').hidden = false;
  $('switchToWebcam').hidden = true; $('switchToFile').hidden = false;
  $('takePictureButton').hidden = false; sync();
  status('Requesting camera access…');
  try {
    const next = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if (current !== cameraVersion) { next.getTracks().forEach(track => track.stop()); return; }
    stream = next;
    const video = document.createElement('video');
    video.srcObject = stream; video.autoplay = true; video.muted = true; video.playsInline = true;
    $('webcamContainer').append(video);
    await video.play();
    if (current !== cameraVersion) return;
    $('takePictureButton').disabled = false; status('Camera ready.');
  } catch { if (current === cameraVersion) { closeCamera(); status('Camera access was unavailable. You can upload an image instead.'); } }
});
$('takePictureButton').addEventListener('click',() => {
  const video = $('webcamContainer').querySelector('video');
  if (!video?.videoWidth || !video.videoHeight) { status('Camera is not ready yet.'); return; }
  const current = cameraVersion;
  const capture = document.createElement('canvas');
  capture.width = video.videoWidth; capture.height = video.videoHeight;
  capture.getContext('2d').drawImage(video,0,0);
  capture.toBlob(blob => {
    if (current !== cameraVersion) return;
    if (!blob) { status('Could not capture an image.'); return; }
    selectFile(new File([blob],'camera.jpg',{type:'image/jpeg'}));
  },'image/jpeg',.9);
});
window.addEventListener('pagehide',()=>{version++;cancelRequest();closeCamera();sync();});
sync();
