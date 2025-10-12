document.addEventListener('DOMContentLoaded', () => {
    const videoUpload = document.getElementById('video-upload');
    const fileNameDisplay = document.getElementById('file-name');
    const videoPreview = document.getElementById('video-preview');
    const processButton = document.getElementById('process-button');
    const generateGifsButton = document.getElementById('generate-gifs-button');
    const gridContainer = document.getElementById('grid-container');
    const rowsInput = document.getElementById('rows');
    const colsInput = document.getElementById('cols');
    const thresholdInput = document.getElementById('threshold');
    const thresholdValue = document.getElementById('threshold-value');
    const paddingTopInput = document.getElementById('padding-top');
    const paddingRightInput = document.getElementById('padding-right');
    const paddingBottomInput = document.getElementById('padding-bottom');
    const paddingLeftInput = document.getElementById('padding-left');
    const gridOverlay = document.getElementById('grid-overlay');
    const gifFpsInput = document.getElementById('gif-fps');
    const gifDurationInput = document.getElementById('gif-duration');
    const embedC2paCheckbox = document.getElementById('embed-c2pa');
    const c2paStatus = document.getElementById('c2pa-status');

    let video;
    let previewLoopId;
    let isCapturing = false;
    let cellFrames = [];
    let gifWorkerBlob = null;
    let cellCanvases = [];
    let hiddenCanvas, hiddenCtx;

    // C2PA related state
    let c2pa, c2paManifest;

    // A new array to hold stable capture dimensions for each cell
    let cellCaptureRects = [];
    // A separate array for preview rects to allow real-time updates without affecting capture
    let cellPreviewRects = [];

    // Preload gif.js worker
    (async function preloadDependencies() {
        try {
            // Preload gif.js worker
            const resp = await fetch('https://cdnjs.cloudflare.com/ajax/libs/gif.js/0.2.0/gif.worker.js');
            gifWorkerBlob = await resp.blob();

            // Configure and preload C2PA library
            const wasmSrc = 'https://cdn.jsdelivr.net/npm/c2pa@0.14.0/dist/assets/wasm/toolkit_bg.wasm';
            const workerSrc = 'https://cdn.jsdelivr.net/npm/c2pa@0.14.0/dist/c2pa.worker.min.js';
            c2pa = await window.c2pa.createC2pa({ wasmSrc, workerSrc });

        } catch (e) {
            console.error("Failed to load dependencies (gif.js worker or C2PA)", e);
            alert("Could not load a required component. Please check your internet connection and try again.");
            c2paStatus.textContent = "C2PA library failed to load.";
        }
    })();

    // Grid state
    let verticalLines = [];
    let horizontalLines = [];
    let draggingLine = { type: null, index: -1 };
    const DRAG_SENSITIVITY = 10; // pixels

    videoUpload.addEventListener('change', async (event) => {
        const file = event.target.files[0];
        if (file) {
            // Reset C2PA state for new file
            c2paManifest = null;
            embedC2paCheckbox.checked = false;
            embedC2paCheckbox.disabled = true;
            c2paStatus.textContent = 'Checking for C2PA data...';
            
            const fileURL = URL.createObjectURL(file);
            videoPreview.src = fileURL;
            video = videoPreview;
            fileNameDisplay.textContent = file.name;

            video.addEventListener('loadedmetadata', () => {
                // Stop any previous loop
                if (previewLoopId) {
                    cancelAnimationFrame(previewLoopId);
                }
                // Setup canvases and start the real-time preview
                setupGridAndCanvases();
                startPreviewLoop();
            }, { once: true });

            // Asynchronously check for C2PA data
            try {
                const { manifest } = await c2pa.read(file);
                if (manifest) {
                    c2paManifest = manifest;
                    c2paStatus.textContent = 'C2PA manifest found!';
                    embedC2paCheckbox.disabled = false;
                } else {
                    c2paStatus.textContent = 'No C2PA manifest found in video.';
                }
            } catch (err) {
                console.error("C2PA read error:", err);
                c2paStatus.textContent = 'Could not read C2PA data from video.';
            }
        }
    });

    thresholdInput.addEventListener('input', (event) => {
        thresholdValue.textContent = event.target.value;
    });

    [rowsInput, colsInput].forEach(input => {
        input.addEventListener('change', () => {
            if (video && video.videoWidth > 0) {
                // Re-initialize grid and canvases for the new dimensions
                setupGridAndCanvases();
            }
        });
    });

    [paddingTopInput, paddingRightInput, paddingBottomInput, paddingLeftInput].forEach(input => {
        input.addEventListener('input', () => {
            if (video && video.videoWidth > 0) {
                updateCellRects(); // Update preview rects in real-time
            }
        });
    });

    processButton.addEventListener('click', () => {
        if (!video || !video.src || video.src.endsWith('placeholder.png')) {
            alert('Please upload a video first.');
            return;
        }

        if (isCapturing) return;

        // --- FIX FOR BOUNCING GIFS ---
        // Pre-calculate the stable source rectangles for each cell before capture.
        // This is now done in updateCellRects and we just copy the latest preview state.
        cellCaptureRects = JSON.parse(JSON.stringify(cellPreviewRects));
        // --- END FIX ---

        video.currentTime = 0;
        isCapturing = true;
        cellFrames = Array.from({ length: rowsInput.value * colsInput.value }, () => []);
        
        processButton.disabled = true;
        processButton.textContent = 'Capturing...';

        const captureDuration = parseFloat(gifDurationInput.value);
        setTimeout(() => {
            isCapturing = false;
            console.log(`Finished capturing ${captureDuration}s of frames.`);
            processButton.disabled = false;
            processButton.textContent = '2. Capture Frames';
        }, captureDuration * 1000);

        video.play().catch(err => {
            alert("Could not play video to capture. Make sure you've interacted with the page.");
            console.error("Video play error:", err);
        });
    });
    
    generateGifsButton.addEventListener('click', () => {
        if (!cellFrames.length) {
            alert('Please process the video first to capture frames.');
            return;
        }
        if (!gifWorkerBlob) {
            alert('GIF generator is not ready. Please wait a moment and try again.');
            return;
        }

        generateGifsButton.disabled = true;
        generateGifsButton.textContent = 'Generating...';

        const gifFps = parseInt(gifFpsInput.value, 10);
        const delay = 1000 / gifFps;
        const totalCells = parseInt(rowsInput.value) * parseInt(colsInput.value);
        let gifsCompleted = 0;

        cellFrames.forEach((frames, index) => {
            const cellContainer = gridContainer.children[index];
            if (!cellContainer) return;

            // Ensure there are frames to process
            if (frames.length === 0) {
                console.warn(`No frames captured for cell ${index}. Skipping GIF generation.`);
                return;
            }

            const statusEl = cellContainer.querySelector('.status');
            statusEl.textContent = 'Building...';

            // --- FIX FOR BOUNCING GIFS ---
            // Standardize all frames to the size of the first frame.
            // This prevents the GIF from jittering if subsequent captured frames have
            // minute, rounding-related size differences (e.g., 1px flicker).
            const firstFrame = frames[0];
            const width = firstFrame.width;
            const height = firstFrame.height;
            
            const workerUrl = URL.createObjectURL(gifWorkerBlob);
            const gif = new GIF({
                workers: 2,
                quality: 10,
                width,
                height,
                workerScript: workerUrl,
                transparent: 0x000000 // Black will be transparent
            });

            // --- FIX FOR GIF PADDING ---
            // The frames are already correctly sized from the capture process,
            // which uses the stable cellCaptureRects. We just need to add them.
            frames.forEach(frame => {
                gif.addFrame(frame, { delay });
            });
            // --- END FIX ---

            gif.on('progress', (p) => {
                statusEl.textContent = `Building... ${(p * 100).toFixed(0)}%`;
            });

            gif.on('finished', async (blob) => {
                URL.revokeObjectURL(workerUrl);
                let finalBlob = blob;
                let c2paJsonBlob = null;
                
                // Embed C2PA data if requested and available
                if (embedC2paCheckbox.checked && c2paManifest) {
                    statusEl.textContent = 'Embedding C2PA...';
                    try {
                        finalBlob = await embedC2paInGif(blob, c2paManifest, index);
                        c2paJsonBlob = new Blob([JSON.stringify(c2paManifest, null, 2)], { type: 'application/json' });
                    } catch (e) {
                        console.error(`Failed to embed C2PA in GIF for cell ${index}`, e);
                        statusEl.textContent = 'C2PA embed failed!';
                    }
                }

                const url = URL.createObjectURL(finalBlob);
                const img = document.createElement('img');
                img.src = url;

                // Clear out the cell container
                cellContainer.innerHTML = ''; 
                cellContainer.appendChild(img);

                // Add status and download links
                const finalStatus = document.createElement('div');
                finalStatus.className = 'status';
                finalStatus.textContent = 'Done!';
                cellContainer.appendChild(finalStatus);
                
                const downloads = document.createElement('div');
                downloads.className = 'download-links';
                
                const gifLink = document.createElement('a');
                gifLink.href = url;
                gifLink.download = `asset_${index}.gif`;
                gifLink.textContent = 'Download GIF';
                downloads.appendChild(gifLink);

                if (c2paJsonBlob) {
                    const jsonLink = document.createElement('a');
                    jsonLink.href = URL.createObjectURL(c2paJsonBlob);
                    jsonLink.download = `asset_${index}_c2pa.json`;
                    jsonLink.textContent = 'Download C2PA';
                    downloads.appendChild(jsonLink);
                }

                cellContainer.appendChild(downloads);

                gifsCompleted++;
                if (gifsCompleted === totalCells) {
                    generateGifsButton.disabled = false;
                    generateGifsButton.textContent = '3. Generate GIFs';
                }
            });

            gif.render();
        });
    });

    async function embedC2paInGif(gifBlob, manifest, cellIndex) {
        // 1. Prepare payload
        const manifestString = JSON.stringify(manifest);
        const compressed = pako.deflate(manifestString);
        
        // Convert Uint8Array to a binary string for btoa
        let binaryString = '';
        const len = compressed.byteLength;
        for (let i = 0; i < len; i++) {
            binaryString += String.fromCharCode(compressed[i]);
        }
        const encoded = btoa(binaryString);
        
        const APP_IDENTIFIER = 'C2PA-GIF'; // 8 chars
        const APP_VERSION = '001';      // 3 chars
        const payload = APP_IDENTIFIER + APP_VERSION + encoded;
        const payloadBytes = new TextEncoder().encode(payload);

        // 2. Prepare Comment
        const commentText = `C2PA manifest in sidecar: asset_${cellIndex}_c2pa.json`;
        const commentBytes = new TextEncoder().encode(commentText);

        // 3. Read original GIF into ArrayBuffer
        const arrayBuffer = await gifBlob.arrayBuffer();
        const view = new Uint8Array(arrayBuffer);
        
        // Find trailer (0x3B), which is typically the last byte
        if (view[view.length - 1] !== 0x3B) {
            throw new Error('Invalid GIF format: missing trailer.');
        }
        const gifWithoutTrailer = view.slice(0, view.length - 1);

        // 4. Create Extension Blocks
        const commentBlock = createGifExtensionBlock(0xFE, commentBytes); // 0xFE = Comment Extension
        const appBlock = createGifApplicationExtension(APP_IDENTIFIER, APP_VERSION, payloadBytes);

        // 5. Combine into new GIF
        const newGifSize = gifWithoutTrailer.length + commentBlock.length + appBlock.length + 1;
        const newGifArray = new Uint8Array(newGifSize);
        
        let offset = 0;
        newGifArray.set(gifWithoutTrailer, offset);
        offset += gifWithoutTrailer.length;
        newGifArray.set(commentBlock, offset);
        offset += commentBlock.length;
        newGifArray.set(appBlock, offset);
        offset += appBlock.length;
        newGifArray[offset] = 0x3B; // Add trailer back

        return new Blob([newGifArray], { type: 'image/gif' });
    }

    function createGifDataSubBlocks(dataBytes) {
        const subBlocks = [];
        for (let i = 0; i < dataBytes.length; i += 255) {
            const chunk = dataBytes.slice(i, i + 255);
            subBlocks.push(chunk.length, ...chunk);
        }
        subBlocks.push(0); // Terminating zero-length sub-block
        return new Uint8Array(subBlocks);
    }

    function createGifExtensionBlock(label, dataBytes) {
        const subBlocks = createGifDataSubBlocks(dataBytes);
        const block = new Uint8Array(2 + subBlocks.length);
        block[0] = 0x21; // Extension Introducer
        block[1] = label;
        block.set(subBlocks, 2);
        return block;
    }

    function createGifApplicationExtension(appId, appAuth, dataBytes) {
        if (appId.length !== 8 || appAuth.length !== 3) {
            throw new Error('Application ID must be 8 chars and Auth Code must be 3 chars.');
        }
        const header = new TextEncoder().encode(appId + appAuth);
        // The Application Extension block header is 11 bytes. The payload here is what follows.
        const fullPayload = new Uint8Array(header.length + dataBytes.length);
        fullPayload.set(header, 0);
        fullPayload.set(dataBytes, header.length);

        // The data needs to be chunked into sub-blocks of max 255 bytes.
        const subBlocks = createGifDataSubBlocks(fullPayload);
        
        // Final block structure: 0x21, 0xFF, 0x0B, <11 bytes header>, <sub-blocks of data>, 0x00
        // The gif.js library seems to handle sub-blocking, but doing it manually is safer for spec compliance.
        // Let's create the full extension block manually.
        
        const block = new Uint8Array(3 + 11 + subBlocks.length);
        block[0] = 0x21; // Extension Introducer
        block[1] = 0xFF; // Application Extension Label
        block[2] = 11; // Block size for App ID + Auth Code
        block.set(new TextEncoder().encode(appId), 3);
        block.set(new TextEncoder().encode(appAuth), 3 + 8);
        block.set(subBlocks, 3 + 11);
        
        return block;
    }

    function setupGridAndCanvases() {
        const rows = parseInt(rowsInput.value);
        const cols = parseInt(colsInput.value);

        gridContainer.innerHTML = '';
        gridContainer.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
        generateGifsButton.style.display = 'inline-block';
        processButton.textContent = '2. Capture Frames';
        
        cellCanvases = [];
        cellFrames = [];
        for (let i = 0; i < rows * cols; i++) {
            const cellContainer = document.createElement('div');
            cellContainer.className = 'cell-container';

            const canvas = document.createElement('canvas');
            const status = document.createElement('div');
            status.className = 'status';
            status.textContent = 'Preview';

            cellContainer.appendChild(canvas);
            cellContainer.appendChild(status);
            gridContainer.appendChild(cellContainer);
            
            cellCanvases.push(canvas);
            cellFrames.push([]);
        }

        resetGridLines();
        updateCellRects(); // <-- FIX: Initialize preview rectangles
        drawGridOverlay();
        setupDragListeners();

        if (!hiddenCanvas) {
            hiddenCanvas = document.createElement('canvas');
            hiddenCtx = hiddenCanvas.getContext('2d', { willReadFrequently: true });
        }
        hiddenCanvas.width = video.videoWidth;
        hiddenCanvas.height = video.videoHeight;
    }

    function startPreviewLoop() {
        if (previewLoopId) {
            cancelAnimationFrame(previewLoopId);
        }

        function updatePreviewLoop() {
            if (video.paused || video.ended || video.videoWidth === 0) {
                previewLoopId = requestAnimationFrame(updatePreviewLoop);
                return;
            }

            // Read settings on every frame for real-time updates
            const rows = parseInt(rowsInput.value);
            const cols = parseInt(colsInput.value);
            const threshold = parseInt(thresholdInput.value);
            
            hiddenCtx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
            
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const cellIndex = r * cols + c;
                    const cellCanvas = cellCanvases[cellIndex];
                    if (!cellCanvas || !cellPreviewRects[cellIndex]) continue;
                    
                    const cellCtx = cellCanvas.getContext('2d');
                    
                    // --- FIX FOR JITTER/BOUNCE ---
                    // Use the pre-calculated, stable dimensions from cellPreviewRects
                    const { sx, sy, sWidth, sHeight } = cellPreviewRects[cellIndex];
                    // --- END FIX ---
                    
                    // Resize canvas only if necessary
                    if (cellCanvas.width !== sWidth) cellCanvas.width = sWidth;
                    if (cellCanvas.height !== sHeight) cellCanvas.height = sHeight;

                    try {
                        const imageData = hiddenCtx.getImageData(sx, sy, sWidth, sHeight);
                        const data = imageData.data;

                        for (let i = 0; i < data.length; i += 4) {
                            if (data[i] <= threshold && data[i + 1] <= threshold && data[i + 2] <= threshold) {
                                data[i + 3] = 0; // Make transparent
                            }
                        }
                        cellCtx.putImageData(imageData, 0, 0);

                        if (isCapturing) {
                            // During capture, use the separate, locked-in cellCaptureRects
                            const captureRect = cellCaptureRects[cellIndex];
                            if (!captureRect) continue;
                            
                            const frameCanvas = document.createElement('canvas');
                            frameCanvas.width = captureRect.sWidth;
                            frameCanvas.height = captureRect.sHeight;
                            const frameCtx = frameCanvas.getContext('2d');

                            // Create a new ImageData from the hidden canvas using capture dimensions
                            const frameImageData = hiddenCtx.getImageData(captureRect.sx, captureRect.sy, captureRect.sWidth, captureRect.sHeight);
                            const frameData = frameImageData.data;
                            for (let i = 0; i < frameData.length; i += 4) {
                                if (frameData[i] <= threshold && frameData[i+1] <= threshold && frameData[i+2] <= threshold) {
                                    frameData[i+3] = 0;
                                }
                            }
                            // Put the processed (transparent) image data onto the frame canvas
                            frameCtx.putImageData(frameImageData, 0, 0);

                            cellFrames[cellIndex].push(frameCanvas);
                        }
                    } catch (e) {
                         if (e instanceof DOMException && e.name === "IndexSizeError") {
                            // This can happen if padding is too large or crop area is outside bounds.
                            // Clear canvas to indicate an issue with settings for this cell.
                            cellCtx.clearRect(0, 0, cellCanvas.width, cellCanvas.height);
                        } else {
                            console.error(`Error processing cell (${r},${c}):`, e);
                            cancelAnimationFrame(previewLoopId); // Stop on critical error
                            return;
                        }
                    }
                }
            }
            previewLoopId = requestAnimationFrame(updatePreviewLoop);
        }
        updatePreviewLoop();
    }

    // New helper function to calculate preview rects on the fly for display purposes
    function updateCellRects() {
        cellPreviewRects = [];
        const rows = parseInt(rowsInput.value);
        const cols = parseInt(colsInput.value);

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                cellPreviewRects.push(getPreviewRect(r, c, rows, cols));
            }
        }
    }

    function getPreviewRect(r, c, rows, cols) {
        const paddingTop = parseInt(paddingTopInput.value) || 0;
        const paddingRight = parseInt(paddingRightInput.value) || 0;
        const paddingBottom = parseInt(paddingBottomInput.value) || 0;
        const paddingLeft = parseInt(paddingLeftInput.value) || 0;

        const xStart = c === 0 ? 0 : verticalLines[c - 1];
        const yStart = r === 0 ? 0 : horizontalLines[r - 1];
        const xEnd = c === cols - 1 ? video.videoWidth : verticalLines[c];
        const yEnd = r === rows - 1 ? video.videoHeight : horizontalLines[r];

        const sx = Math.round(xStart + paddingLeft);
        const sy = Math.round(yStart + paddingTop);
        const sWidth = Math.round(xEnd - paddingRight) - sx;
        const sHeight = Math.round(yEnd - paddingBottom) - sy;

        return {
            sx,
            sy,
            sWidth: sWidth > 0 ? sWidth : 1,
            sHeight: sHeight > 0 ? sHeight : 1
        };
    }

    function resetGridLines() {
        const rows = parseInt(rowsInput.value);
        const cols = parseInt(colsInput.value);
        const { videoWidth, videoHeight } = video;

        verticalLines = [];
        for (let i = 1; i < cols; i++) {
            verticalLines.push((videoWidth / cols) * i);
        }

        horizontalLines = [];
        for (let i = 1; i < rows; i++) {
            horizontalLines.push((videoHeight / rows) * i);
        }
    }

    function drawGridOverlay() {
        const { clientWidth, clientHeight } = gridOverlay;
        gridOverlay.width = clientWidth;
        gridOverlay.height = clientHeight;

        const ctx = gridOverlay.getContext('2d');
        ctx.clearRect(0, 0, clientWidth, clientHeight);
        ctx.strokeStyle = 'rgba(255, 255, 0, 0.7)';
        ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
        ctx.shadowBlur = 4;

        const { videoWidth, videoHeight } = video;

        verticalLines.forEach(x => {
            const canvasX = (x / videoWidth) * clientWidth;
            ctx.beginPath();
            ctx.moveTo(canvasX, 0);
            ctx.lineTo(canvasX, clientHeight);
            ctx.stroke();
        });

        horizontalLines.forEach(y => {
            const canvasY = (y / videoHeight) * clientHeight;
            ctx.beginPath();
            ctx.moveTo(0, canvasY);
            ctx.lineTo(clientWidth, canvasY);
            ctx.stroke();
        });
    }
    
    function setupDragListeners() {
        gridOverlay.style.pointerEvents = 'auto';
        gridOverlay.style.cursor = 'crosshair';

        gridOverlay.addEventListener('mousedown', handleMouseDown);
        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        window.addEventListener('resize', drawGridOverlay); // Redraw on resize
    }
    
    function getMousePos(evt) {
        const rect = gridOverlay.getBoundingClientRect();
        return {
            x: evt.clientX - rect.left,
            y: evt.clientY - rect.top
        };
    }

    function handleMouseDown(e) {
        const pos = getMousePos(e);
        const scaleX = video.videoWidth / gridOverlay.clientWidth;
        const scaleY = video.videoHeight / gridOverlay.clientHeight;

        for (let i = 0; i < verticalLines.length; i++) {
            if (Math.abs(pos.x - verticalLines[i] / scaleX) < DRAG_SENSITIVITY) {
                draggingLine = { type: 'v', index: i };
                gridOverlay.style.cursor = 'ew-resize';
                return;
            }
        }
        for (let i = 0; i < horizontalLines.length; i++) {
            if (Math.abs(pos.y - horizontalLines[i] / scaleY) < DRAG_SENSITIVITY) {
                draggingLine = { type: 'h', index: i };
                gridOverlay.style.cursor = 'ns-resize';
                return;
            }
        }
    }

    function handleMouseMove(e) {
        if (!draggingLine.type) return;
        
        const pos = getMousePos(e);
        const scaleX = video.videoWidth / gridOverlay.clientWidth;
        const scaleY = video.videoHeight / gridOverlay.clientHeight;

        if (draggingLine.type === 'v') {
            const newX = pos.x * scaleX;
            const prevLineX = draggingLine.index > 0 ? verticalLines[draggingLine.index - 1] : 0;
            const nextLineX = draggingLine.index < verticalLines.length - 1 ? verticalLines[draggingLine.index + 1] : video.videoWidth;
            
            verticalLines[draggingLine.index] = Math.max(prevLineX, Math.min(newX, nextLineX));
            updateCellRects();

        } else if (draggingLine.type === 'h') {
            const newY = pos.y * scaleY;
            const prevLineY = draggingLine.index > 0 ? horizontalLines[draggingLine.index - 1] : 0;
            const nextLineY = draggingLine.index < horizontalLines.length - 1 ? horizontalLines[draggingLine.index + 1] : video.videoHeight;
            
            horizontalLines[draggingLine.index] = Math.max(prevLineY, Math.min(newY, nextLineY));
            updateCellRects();
        }
        
        drawGridOverlay();
    }

    function handleMouseUp() {
        draggingLine = { type: null, index: -1 };
        gridOverlay.style.cursor = 'crosshair';
    }
});