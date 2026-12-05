import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { decode, encodingExists } from 'iconv-lite';
import { getConfig } from './config';
import { DataSource } from './dataSource';
import { GitCommit, GitCommitDetails, GitFileChange } from './types';
import { getNonce, showErrorMessage, showInformationMessage, viewFileDiffBetweenCommits, viewFileDiffWithPreviousCommit, viewFileDiffWithWorkingFile } from './utils';
import { Disposable } from './utils/disposable';

type DiffMode = 'working' | 'previous' | 'compare';
export type WhitespaceIgnoreMode = 'none' | 'trim' | 'spaceChange' | 'all';

interface FileHistoryViewMessage {
	command: 'requestDiff' | 'openExternalDiff' | 'openFolderFileDiff' | 'openFolderFileHistory';
	mode: DiffMode;
	commitHash?: string;
	baseHash?: string;
	targetHash?: string;
	whitespaceMode?: WhitespaceIgnoreMode;
	filePath?: string;
	requestId?: number;
}

interface DiffLine {
	type: 'context' | 'add' | 'del';
	oldLine: number | null;
	newLine: number | null;
	content: string;
}

export interface DiffResponse {
	lines: DiffLine[];
	additions: number;
	deletions: number;
	identical: boolean;
	whitespaceMode: WhitespaceIgnoreMode;
}

/**
 * Displays file history and revision diffs in a single Webview.
 */
export class FileHistoryView extends Disposable {
	private readonly panel: vscode.WebviewPanel;
	private readonly repo: string;
	private readonly filePath: string;
	private readonly isDirectory: boolean;
	private readonly commits: ReadonlyArray<GitCommit>;
	private readonly dataSource: DataSource;
	private readonly defaultWhitespaceMode: WhitespaceIgnoreMode;
	private readonly fileContentCache = new Map<string, string>();

	private constructor(repo: string, filePath: string, selectedCommitHash: string, commits: ReadonlyArray<GitCommit>, dataSource: DataSource, isDirectory: boolean) {
		super();
		this.repo = repo;
		this.filePath = filePath;
		this.isDirectory = isDirectory;
		this.commits = commits;
		this.dataSource = dataSource;
		this.defaultWhitespaceMode = vscode.workspace.getConfiguration('diffEditor').get('ignoreTrimWhitespace', false) ? 'trim' : 'none';
		const title = isDirectory
			? 'Folder History: ' + path.basename(filePath === '' ? repo : filePath)
			: 'File History: ' + path.basename(filePath);
		this.panel = vscode.window.createWebviewPanel(
			'git-graph-file-history',
			title,
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);
		this.panel.webview.html = this.getHtml(selectedCommitHash, this.defaultWhitespaceMode, isDirectory);

		this.registerDisposables(
			this.panel.onDidDispose(() => {
				this.fileContentCache.clear();
				this.dispose();
			}),
			this.panel.webview.onDidReceiveMessage((message: FileHistoryViewMessage) => {
				if (message.command === 'requestDiff') {
					void this.renderDiff(message);
				} else if (message.command === 'openExternalDiff') {
					void this.openExternalDiff(message);
				} else if (message.command === 'openFolderFileDiff') {
					void this.openFolderFileDiff(message);
				} else if (message.command === 'openFolderFileHistory') {
					void this.openFolderFileHistory(message);
				}
			}),
			this.panel
		);
	}

	public static async open(repo: string, filePath: string, selectedCommitHash: string | null, commits: ReadonlyArray<GitCommit>, dataSource: DataSource, isDirectory: boolean = false) {
		const selectedCommit = (selectedCommitHash !== null ? commits.find(commit => commit.hash === selectedCommitHash) : undefined) || commits[0];
		if (selectedCommit === undefined) {
			showErrorMessage('Unable to Load File History: no commits were returned for ' + filePath + '.');
			return;
		}

		const view = new FileHistoryView(repo, filePath, selectedCommit.hash, commits, dataSource, isDirectory);
		view.panel.reveal();
	}

	private getHtml(selectedCommitHash: string, defaultWhitespaceMode: WhitespaceIgnoreMode, isDirectory: boolean) {
		const nonce = getNonce();
		const rows = this.commits.map((commit, index) => {
			const hash = escapeHtml(commit.hash);
			const shortHash = escapeHtml(commit.hash.substring(0, 8));
			return '<tr class="commitRow' + (commit.hash === selectedCommitHash ? ' selected' : '') + '" data-hash="' + hash + '" data-index="' + index + '">' +
				'<td class="colCheck"><input class="compareCheckbox" type="checkbox" data-hash="' + hash + '" aria-label="Select ' + shortHash + ' for comparison"></td>' +
				'<td class="colRole"><span class="revisionBadge hidden" aria-live="polite"></span></td>' +
				'<td class="colHash"><button class="commitButton" data-hash="' + hash + '" title="' + hash + '">' + shortHash + '</button></td>' +
				'<td class="colMessage" title="' + escapeHtml(commit.message) + '">' + escapeHtml(commit.message) + '</td>' +
				'<td class="colAuthor" title="' + escapeHtml(commit.author) + '">' + escapeHtml(commit.author) + '</td>' +
				'<td class="colDate">' + escapeHtml(new Date(commit.date * 1000).toLocaleString()) + '</td></tr>';
		}).join('');

		return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
			'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'nonce-' + nonce + '\'">' +
			'<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>File History</title><style>' +
			':root{color-scheme:light dark}*{box-sizing:border-box}html,body,#container{height:100vh;overflow:hidden;display:flex;flex-direction:column}' +
			'body{margin:0;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}' +
			'#container{min-height:0}#topPane{height:40%;min-height:120px;flex:0 0 40%;display:flex;flex-direction:column;overflow:hidden;padding:0 14px}' +
			'.topHeader{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:58px;flex:none;border-bottom:1px solid var(--vscode-panel-border)}' +
			'.topTitle{display:flex;align-items:baseline;gap:12px;min-width:0}.topTitle strong{font-size:1.15em;font-weight:600;white-space:nowrap}' +
			'#filePath{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground)}' +
			'.topActions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex:none}.commitCount{white-space:nowrap;color:var(--vscode-descriptionForeground)}' +
			'#compareBar{display:flex;align-items:center;gap:8px;padding:4px 8px;border:1px solid var(--vscode-panel-border);border-radius:3px;background:var(--vscode-editor-inactiveSelectionBackground);white-space:nowrap}' +
			'#compareBarText{font-size:.92em}button{font:inherit;color:inherit;background:var(--vscode-button-secondaryBackground);border:0;border-radius:2px;cursor:pointer}' +
			'button:hover{background:var(--vscode-button-secondaryHoverBackground)}button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}.hidden{display:none!important}' +
			'#clearSelection{padding:3px 8px}.historyTableContainer{flex:1;min-height:0;overflow:auto}.historyTable{width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed}' +
			'.historyTable thead th{position:sticky;top:0;z-index:1;padding:7px 8px;text-align:left;background:var(--vscode-editor-background);color:var(--vscode-descriptionForeground);font-weight:600;border-bottom:1px solid var(--vscode-panel-border)}' +
			'.historyTable tbody tr{padding:6px 8px;border-bottom:1px solid var(--vscode-panel-border);cursor:pointer}.historyTable tbody td{padding:6px 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-bottom:1px solid var(--vscode-panel-border)}' +
			'.historyTable tbody tr:hover{background:var(--vscode-list-hoverBackground)}.historyTable tbody tr.selected{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}' +
			'.colCheck{width:40px;text-align:center}.compareCheckbox{width:18px;height:18px;cursor:pointer;vertical-align:middle;accent-color:var(--vscode-focusBorder);margin:0}' +
			'.colRole{width:112px}.revisionBadge{display:inline-block;padding:3px 7px;border-radius:10px;font-size:.78em;font-weight:600;white-space:nowrap}.revisionBadge.selected{color:var(--vscode-foreground);background:var(--vscode-editor-inactiveSelectionBackground)}' +
			'.revisionBadge.base{color:var(--vscode-textLink-foreground);background:var(--vscode-editorInfo-background)}.revisionBadge.compare{color:var(--vscode-gitDecoration-addedResourceForeground,var(--vscode-foreground));background:var(--vscode-diffEditor-insertedTextBackground)}' +
			'.colHash{width:94px}.commitButton{padding:3px 4px;background:transparent;font-family:var(--vscode-editor-font-family,monospace);color:var(--vscode-textLink-foreground)}' +
			'.colAuthor{width:18%}.colDate{width:20%;color:var(--vscode-descriptionForeground)}.colMessage{width:auto}' +
			'#fhResizer{height:5px;min-height:5px;flex:none;cursor:row-resize;background:var(--vscode-panel-border);touch-action:none}' +
			'#fhResizer:hover,#fhResizer.dragging{background:var(--vscode-focusBorder)}#bottomPane{min-height:140px;flex:1;display:flex;flex-direction:column;overflow:hidden}' +
			'.diffToolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px;border-bottom:1px solid var(--vscode-panel-border);flex:none}' +
			'.toolbarLeft,.toolbarRight,.toolbarGroup,.diffActions{display:flex;align-items:center;gap:5px;min-width:0}.toolbarGroup{padding:2px;border:1px solid var(--vscode-panel-border);border-radius:4px}' +
			'.diffToolbar button{padding:5px 8px;white-space:nowrap}.diffToolbar button.active{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}' +
			'.diffToolbar button:disabled{opacity:.45;cursor:default}#diffNavCounter{padding:0 6px;font-size:.85em;color:var(--vscode-descriptionForeground);font-variant-numeric:tabular-nums;white-space:nowrap}' +
			'#whitespaceModeSelect{font:inherit;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border);border-radius:2px;padding:5px 7px;max-width:245px}' +
			'#whitespaceModeSelect.active{border-color:var(--vscode-focusBorder)}' +
			'#diffStats{white-space:nowrap;font-variant-numeric:tabular-nums}.addCount{color:var(--vscode-gitDecoration-addedResourceForeground,var(--vscode-foreground))}.deleteCount{color:var(--vscode-gitDecoration-deletedResourceForeground,var(--vscode-errorForeground))}' +
			'#diffSubtitle{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);font-size:.9em}#openDiff{padding:5px 8px}' +
			'#diffMetadata{display:flex;align-items:center;gap:9px;padding:5px 12px;border-bottom:1px solid var(--vscode-panel-border);flex:none;min-width:0;font-size:.9em}' +
			'#diffCommit{font-weight:600;white-space:nowrap}#diffAuthor{color:var(--vscode-descriptionForeground);white-space:nowrap}#diffMessage{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
			'#diffError{padding:8px 12px;color:var(--vscode-errorForeground);flex:none}#diffBodyWrap{display:flex;flex:1;min-height:0;overflow:hidden;position:relative}' +
			'#diffBody{overflow:auto;min-height:0;min-width:0;flex:1;font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,13px)}' +
			'#diffOverviewRuler{flex:none;width:14px;position:relative;border-left:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background);cursor:pointer;user-select:none}' +
			'.diffRulerMarker{position:absolute;left:2px;right:2px;min-height:3px;border-radius:1px;pointer-events:none}' +
			'.diffRulerMarker.add{background:var(--vscode-editorOverviewRuler-addedForeground,var(--vscode-gitDecoration-addedResourceForeground,#4ade80))}' +
			'.diffRulerMarker.del{background:var(--vscode-editorOverviewRuler-deletedForeground,var(--vscode-gitDecoration-deletedResourceForeground,#f87171))}' +
			'.diffRulerMarker.mod{background:linear-gradient(to right,var(--vscode-editorOverviewRuler-deletedForeground,#f87171) 50%,var(--vscode-editorOverviewRuler-addedForeground,#4ade80) 50%)}' +
			'.diffRulerMarker.active{left:0;right:0;outline:1px solid var(--vscode-focusBorder);z-index:2}' +
			'.diffRulerViewport{position:absolute;left:0;right:0;background:var(--vscode-scrollbarSlider-background,rgba(121,121,121,.28));border:1px solid var(--vscode-scrollbarSlider-hoverBackground,rgba(121,121,121,.45));pointer-events:none;z-index:1}' +
			'.diffTable{width:max-content;min-width:100%;border-collapse:collapse;table-layout:auto}.diffTable td{height:1.5em;line-height:1.5em;padding:0 8px;vertical-align:top;white-space:pre;overflow:hidden}' +
			'.diffTable .lineNumber{width:48px;text-align:right;color:var(--vscode-editorLineNumber-foreground);user-select:none;border-right:1px solid var(--vscode-panel-border)}' +
			'.diffTable tr.activeHunk td.lineNumber{box-shadow:inset 3px 0 0 var(--vscode-focusBorder)}' +
			'.diffTable td.code{white-space:pre}.diffSplitContainer{display:flex;width:100%;min-height:100%;align-items:stretch}.diffPane{flex:1 1 50%;min-width:0;overflow-x:auto;overflow-y:hidden}.diffPane.oldPane{border-right:1px solid var(--vscode-panel-border)}' +
			'.diffTable .removed{background:var(--vscode-diffEditor-removedTextBackground)}.diffTable .inserted{background:var(--vscode-diffEditor-insertedTextBackground)}.diffTable .cell-empty{background:var(--vscode-editor-background)}' +
			'#diffBody.unified .diffTable .lineNumber{width:55px}' +
			'.folderCommitMessage{white-space:pre-wrap;padding:10px 12px;border-bottom:1px solid var(--vscode-panel-border);font-family:var(--vscode-font-family)}' +
			'.folderChangesTable{width:100%;border-collapse:collapse;table-layout:fixed}.folderChangesTable col.statusColumn{width:48px}.folderChangesTable col.linesColumn{width:92px}.folderChangesTable col.historyColumn{width:36px}' +
			'.folderChangesTable th,.folderChangesTable td{padding:7px 8px;text-align:left;border-bottom:1px solid var(--vscode-panel-border)}' +
			'.folderChangesTable th{position:sticky;top:0;background:var(--vscode-editor-background);color:var(--vscode-descriptionForeground);z-index:1}.folderChangesTable tbody tr{cursor:pointer}' +
			'.folderChangesTable tbody tr:hover{background:var(--vscode-list-hoverBackground)}.folderChangesTable .statusCell{width:48px;padding-left:6px;padding-right:4px}.folderChangesTable .filePathCell{white-space:normal;overflow-wrap:anywhere;word-break:break-word;min-width:0}' +
			'.folderChangesTable .linesCell{width:92px;white-space:nowrap;text-align:right;padding-left:4px;padding-right:8px}.folderChangesTable .historyCell{width:36px;text-align:center;padding-left:3px;padding-right:3px}' +
			'.folderStatus{display:inline-block;min-width:24px;padding:2px 5px;text-align:center;font-weight:600;border-radius:3px;background:var(--vscode-editor-inactiveSelectionBackground)}' +
			'.folderStatus.status-A{color:var(--vscode-gitDecoration-addedResourceForeground)}.folderStatus.status-D{color:var(--vscode-gitDecoration-deletedResourceForeground)}.folderHistoryButton{padding:3px 7px}' +
			'@media(max-width:850px){.topHeader,.diffToolbar{align-items:flex-start;flex-wrap:wrap}.topActions{flex-wrap:wrap}.toolbarLeft,.toolbarRight{flex-wrap:wrap}#diffSubtitle{max-width:180px}.colAuthor{width:14%}.colDate{width:18%}}' +
			'</style></head><body><main id="container"><section id="topPane"><header class="topHeader"><div class="topTitle"><strong>' + (isDirectory ? 'Folder History' : 'File History') + '</strong><span id="filePath">' +
			escapeHtml(isDirectory && this.filePath === '' ? path.basename(this.repo) : this.filePath) + '</span></div><div class="topActions"><span class="commitCount">' + this.commits.length + ' commits</span>' +
			'<div id="compareBar" class="hidden"><span id="compareBarText"></span><button id="clearSelection">Clear</button></div></div></header>' +
			'<div class="historyTableContainer"><table class="historyTable"><thead><tr><th class="colCheck" aria-label="Select"></th><th class="colRole">Role</th>' +
			'<th class="colHash">Commit</th><th class="colMessage">Message</th><th class="colAuthor">Author</th><th class="colDate">Date</th></tr></thead><tbody>' +
			rows + '</tbody></table></div></section><div id="fhResizer" role="separator" aria-orientation="horizontal" aria-label="Resize history and diff panels" tabindex="0"></div>' +
			'<section id="bottomPane"><div class="diffToolbar"><div class="toolbarLeft"><div id="singleModeGroup" class="toolbarGroup">' +
			'<button id="workingButton" class="active">vs Working</button><button id="previousButton">vs Previous</button></div>' +
			'<span id="diffStats"><span class="addCount">+0</span> <span class="deleteCount">-0</span></span><span id="diffSubtitle">Loading diff…</span></div>' +
			'<div class="toolbarRight"><div class="diffActions"><div id="diffNavGroup" class="toolbarGroup' + (isDirectory ? ' hidden' : '') + '">' +
			'<button id="prevDiffButton" title="Previous change (Alt+Up / Shift+F7)" aria-label="Previous change" disabled>↑ Prev</button><span id="diffNavCounter">0 / 0</span>' +
			'<button id="nextDiffButton" title="Next change (Alt+Down / F7)" aria-label="Next change" disabled>↓ Next</button></div><select id="whitespaceModeSelect" title="Whitespace diff option">' +
			'<option value="none">Whitespace: Exact</option><option value="trim">Whitespace: Ignore Trim</option><option value="spaceChange">Whitespace: Ignore Space Change</option><option value="all">Whitespace: Ignore All</option></select>' +
			'<div id="layoutGroup" class="toolbarGroup"><button id="sideBySideButton" class="active">Side-by-Side</button><button id="inlineButton">Unified</button></div></div>' +
			'<button id="openDiff" title="Open in VS Code Diff" aria-label="Open in VS Code Diff">Open in VS Code Diff</button></div></div>' +
			'<div id="diffMetadata"><span id="diffCommit"></span><span id="diffAuthor"></span><span id="diffMessage"></span></div>' +
			'<div id="diffError" class="hidden"></div><div id="diffBodyWrap"><div id="diffBody"></div><div id="diffOverviewRuler" class="hidden" aria-label="Diff overview ruler"></div></div></section></main><script nonce="' + nonce + '">' +
			'const vscode=acquireVsCodeApi();const commits=' + JSON.stringify(this.commits.map(commit => ({ hash: commit.hash, parents: commit.parents }))) + ';' +
			'const selectedCommit=' + JSON.stringify(selectedCommitHash) + ';const isDirectory=' + JSON.stringify(isDirectory) + ';const initialWhitespaceMode=' + JSON.stringify(defaultWhitespaceMode) + ';let whitespaceMode=initialWhitespaceMode;' +
			'let mode="working";let singleMode="working";let baseHash="";let targetHash=selectedCommit;let requestId=0;let compareHashes=[];' +
			'const rows=Array.from(document.querySelectorAll(".commitRow"));const selectedRow=hash=>rows.find(row=>row.dataset.hash===hash);' +
			'const shortHash=hash=>hash?hash.substring(0,8):"";' +
			'const compareBar=document.getElementById("compareBar");const statusText=document.getElementById("compareBarText");const clearButton=document.getElementById("clearSelection");const singleModeGroup=document.getElementById("singleModeGroup");' +
			'const whitespaceModeSelect=document.getElementById("whitespaceModeSelect");whitespaceModeSelect.value=whitespaceMode;whitespaceModeSelect.classList.toggle("active",whitespaceMode!=="none");' +
			'if(isDirectory){singleModeGroup.classList.add("hidden");document.getElementById("diffStats").classList.add("hidden");document.querySelector(".diffActions").classList.add("hidden");document.getElementById("openDiff").classList.add("hidden");}' +
			'function updateSelection(){rows.forEach(row=>{const badge=row.querySelector(".revisionBadge");row.querySelector(".compareCheckbox").checked=compareHashes.indexOf(row.dataset.hash)!==-1;badge.textContent="";badge.className="revisionBadge hidden";});' +
			'singleModeGroup.classList.toggle("hidden",compareHashes.length===2);if(compareHashes.length===2){const first=compareHashes[0],second=compareHashes[1];const older=Number(selectedRow(first).dataset.index)>Number(selectedRow(second).dataset.index)?first:second;const newer=older===first?second:first;' +
			'const baseBadge=selectedRow(older).querySelector(".revisionBadge");baseBadge.textContent="Base";baseBadge.className="revisionBadge base";const compareBadge=selectedRow(newer).querySelector(".revisionBadge");compareBadge.textContent="Compare";compareBadge.className="revisionBadge compare";' +
			'statusText.textContent="Comparing "+shortHash(older)+" ↔ "+shortHash(newer);compareBar.classList.remove("hidden");requestDiff("compare",older,newer);return;}' +
			'if(compareHashes.length===1){const selected=compareHashes[0];selectedRow(selected).querySelector(".revisionBadge").className="revisionBadge selected";selectedRow(selected).querySelector(".revisionBadge").textContent="Selected";statusText.textContent="Select 1 more commit to compare";compareBar.classList.remove("hidden");return;}compareBar.classList.add("hidden");}' +
			'function requestDiff(nextMode,base,target){mode=nextMode;if(mode!=="compare")singleMode=mode;baseHash=base||"";targetHash=target;document.getElementById("diffSubtitle").textContent="Loading diff…";' +
			'document.getElementById("workingButton").classList.toggle("active",singleMode==="working");document.getElementById("previousButton").classList.toggle("active",singleMode==="previous");' +
			'vscode.postMessage({command:"requestDiff",mode:mode,commitHash:targetHash,baseHash:baseHash,targetHash:targetHash,whitespaceMode:whitespaceMode,requestId:++requestId});}' +
			'function clearCompare(){compareHashes=[];updateSelection();requestDiff(singleMode,"",targetHash);}' +
			'function toggleCompare(hash){const wasComparing=compareHashes.length===2;const index=compareHashes.indexOf(hash);if(index!==-1)compareHashes.splice(index,1);else{compareHashes.push(hash);if(compareHashes.length>2)compareHashes.shift();}rows.forEach(row=>row.classList.toggle("selected",compareHashes.indexOf(row.dataset.hash)!==-1));updateSelection();' +
			'if(compareHashes.length!==2&&(wasComparing||compareHashes.length===1))requestDiff(singleMode,"",compareHashes[0]||targetHash);}' +
			'function selectSingle(hash){compareHashes=[];rows.forEach(row=>row.classList.toggle("selected",row.dataset.hash===hash));updateSelection();requestDiff(singleMode,"",hash);}' +
			'rows.forEach(row=>row.addEventListener("click",event=>{if(event.target.closest("input"))return;if(event.ctrlKey||event.metaKey)toggleCompare(row.dataset.hash);else selectSingle(row.dataset.hash);}));' +
			'document.querySelectorAll(".compareCheckbox").forEach(checkbox=>checkbox.addEventListener("change",()=>toggleCompare(checkbox.dataset.hash)));' +
			'document.getElementById("clearSelection").addEventListener("click",clearCompare);' +
			'document.getElementById("workingButton").addEventListener("click",()=>requestDiff("working","",targetHash));' +
			'document.getElementById("previousButton").addEventListener("click",()=>requestDiff("previous","",targetHash));' +
			'document.getElementById("openDiff").addEventListener("click",()=>vscode.postMessage({command:"openExternalDiff",mode:mode,commitHash:targetHash,baseHash:baseHash,targetHash:targetHash}));' +
			'whitespaceModeSelect.addEventListener("change",()=>{whitespaceMode=whitespaceModeSelect.value;whitespaceModeSelect.classList.toggle("active",whitespaceMode!=="none");requestDiff(mode,baseHash,targetHash);});' +
			'const viewer=document.getElementById("diffBody"),ruler=document.getElementById("diffOverviewRuler"),prevDiffButton=document.getElementById("prevDiffButton"),nextDiffButton=document.getElementById("nextDiffButton"),diffNavCounter=document.getElementById("diffNavCounter");' +
			'let diffHunks=[],activeHunkIndex=-1,rulerViewport=null;' +
			'function updateDiffNav(){prevDiffButton.disabled=nextDiffButton.disabled=diffHunks.length===0;diffNavCounter.textContent=(activeHunkIndex+1)+" / "+diffHunks.length;}' +
			'function resetDiffNavigation(){diffHunks=[];activeHunkIndex=-1;rulerViewport=null;ruler.replaceChildren();ruler.classList.add("hidden");updateDiffNav();}' +
			'function updateRulerViewport(){if(!rulerViewport)return;const height=viewer.scrollHeight;if(!height){rulerViewport.style.top="0%";rulerViewport.style.height="100%";return;}rulerViewport.style.top=(viewer.scrollTop/height*100)+"%";rulerViewport.style.height=(Math.min(viewer.clientHeight,height)/height*100)+"%";}' +
			'function activateHunk(index){if(index<0||index>=diffHunks.length)return;if(activeHunkIndex>=0){const previous=diffHunks[activeHunkIndex];previous.rows.forEach(row=>row.forEach(element=>element.classList.remove("activeHunk")));previous.marker.classList.remove("active");}' +
			'activeHunkIndex=index;const hunk=diffHunks[index];hunk.rows.forEach(row=>row.forEach(element=>element.classList.add("activeHunk")));hunk.marker.classList.add("active");updateDiffNav();' +
			'viewer.scrollTop+=hunk.rows[0][0].getBoundingClientRect().top-viewer.getBoundingClientRect().top-viewer.clientHeight*.25;updateRulerViewport();}' +
			'function moveDiff(direction){if(!diffHunks.length)return;activateHunk(activeHunkIndex<0?(direction>0?0:diffHunks.length-1):(activeHunkIndex+direction+diffHunks.length)%diffHunks.length);}' +
			'prevDiffButton.addEventListener("click",()=>moveDiff(-1));nextDiffButton.addEventListener("click",()=>moveDiff(1));' +
			'window.addEventListener("keydown",event=>{const target=event.target;if(target&&["INPUT","SELECT","TEXTAREA"].includes(target.tagName)||!diffHunks.length)return;' +
			'if(event.key==="F7"){event.preventDefault();moveDiff(event.shiftKey?-1:1);}else if(event.altKey&&(event.key==="ArrowDown"||event.key==="ArrowUp")){event.preventDefault();moveDiff(event.key==="ArrowDown"?1:-1);}});' +
			'viewer.addEventListener("scroll",updateRulerViewport);window.addEventListener("resize",updateRulerViewport);' +
			'let rulerDragging=false;function scrollFromRuler(event){const rect=ruler.getBoundingClientRect();if(!rect.height)return;const ratio=Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height));viewer.scrollTop=ratio*viewer.scrollHeight-viewer.clientHeight/2;updateRulerViewport();}' +
			'ruler.addEventListener("mousedown",event=>{if(event.button!==0)return;rulerDragging=true;scrollFromRuler(event);event.preventDefault();});' +
			'window.addEventListener("mousemove",event=>{if(rulerDragging)scrollFromRuler(event);});window.addEventListener("mouseup",()=>{rulerDragging=false;});' +
			'let inline=false;let lastDiffData=null;function setLayout(nextInline){inline=nextInline;viewer.classList.toggle("unified",inline);document.getElementById("sideBySideButton").classList.toggle("active",!inline);document.getElementById("inlineButton").classList.toggle("active",inline);if(lastDiffData&&!isDirectory)renderDiff(lastDiffData,true);}' +
			'document.getElementById("sideBySideButton").addEventListener("click",()=>setLayout(false));document.getElementById("inlineButton").addEventListener("click",()=>setLayout(true));setLayout(false);' +
			'const history=document.getElementById("topPane");const resizer=document.getElementById("fhResizer");let dragY=0,startHeight=0;' +
			'let dragging=false;resizer.addEventListener("mousedown",event=>{dragging=true;dragY=event.clientY;startHeight=history.getBoundingClientRect().height;resizer.classList.add("dragging");event.preventDefault();});' +
			'window.addEventListener("mousemove",event=>{if(!dragging)return;const total=document.getElementById("container").clientHeight;const height=Math.max(120,Math.min(total-145,startHeight+event.clientY-dragY));history.style.flex="0 0 "+height+"px";history.style.height=height+"px";updateRulerViewport();});' +
			'window.addEventListener("mouseup",()=>{dragging=false;resizer.classList.remove("dragging");updateRulerViewport();});' +
			'function addCell(row,text,className){const cell=document.createElement("td");cell.className=className;cell.textContent=text;row.appendChild(cell);}' +
			'function renderDiff(data,preserveActive){const selected=preserveActive?activeHunkIndex:-1;resetDiffNavigation();viewer.replaceChildren();document.querySelector("#diffStats .addCount").textContent="+"+data.additions;document.querySelector("#diffStats .deleteCount").textContent="-"+data.deletions;' +
			'document.getElementById("diffCommit").textContent=shortHash(data.commit.hash);document.getElementById("diffAuthor").textContent=data.commit.author+" · "+new Date(data.commit.date*1000).toLocaleString();' +
			'document.getElementById("diffMessage").textContent=data.commit.message;document.getElementById("diffSubtitle").textContent=data.description;' +
			'if(data.identical){viewer.textContent=data.whitespaceMode==="none"?"No differences found.":"No differences found (whitespace ignored: "+data.whitespaceMode+").";document.getElementById("diffError").classList.add("hidden");return;}' +
			'const visualRows=[];const addVisualRow=(type,rows)=>visualRows.push({type:type,rows:rows});' +
			'const finishDiff=()=>{visualRows.forEach((row,index)=>{if(row.type==="context")return;let hunk=diffHunks[diffHunks.length-1];if(!hunk||hunk.startRow+hunk.rowCount!==index){hunk={startRow:index,rowCount:0,type:row.type,rows:[]};diffHunks.push(hunk);}else if(hunk.type!==row.type)hunk.type="mod";hunk.rowCount++;hunk.rows.push(row.rows);});' +
			'if(diffHunks.length){ruler.classList.remove("hidden");diffHunks.forEach(hunk=>{const marker=document.createElement("div");marker.className="diffRulerMarker "+hunk.type;marker.style.top=(hunk.startRow/visualRows.length*100)+"%";marker.style.height=(hunk.rowCount/visualRows.length*100)+"%";hunk.marker=marker;ruler.appendChild(marker);});' +
			'rulerViewport=document.createElement("div");rulerViewport.className="diffRulerViewport";ruler.appendChild(rulerViewport);updateRulerViewport();}updateDiffNav();if(selected>=0&&selected<diffHunks.length)activateHunk(selected);document.getElementById("diffError").classList.add("hidden");};' +
			'const createTable=()=>{const table=document.createElement("table");table.className="diffTable";const body=document.createElement("tbody");table.appendChild(body);return {table:table,body:body};};' +
			'if(inline){const result=createTable();data.lines.forEach(line=>{const row=document.createElement("tr");addCell(row,line.oldLine===null?"":String(line.oldLine),"lineNumber");addCell(row,line.newLine===null?"":String(line.newLine),"lineNumber");' +
			'addCell(row,(line.type==="add"?"+ ":line.type==="del"?"- ":"  ")+line.content,"code "+(line.type==="add"?"inserted":line.type==="del"?"removed":""));result.body.appendChild(row);addVisualRow(line.type,[row]);});' +
			'viewer.appendChild(result.table);finishDiff();return;}' +
			'const split=document.createElement("div");split.className="diffSplitContainer";const oldPane=document.createElement("div");oldPane.className="diffPane oldPane";const newPane=document.createElement("div");newPane.className="diffPane newPane";' +
			'const oldTable=createTable(),newTable=createTable();oldPane.appendChild(oldTable.table);newPane.appendChild(newTable.table);split.appendChild(oldPane);split.appendChild(newPane);' +
			'const addPaneRow=(body,lineNumber,text,type)=>{const row=document.createElement("tr");addCell(row,lineNumber===null?"":String(lineNumber),"lineNumber");addCell(row,text,"code "+type);body.appendChild(row);return row;};' +
			'const addSplitRow=(oldText,newText,oldType,newType,oldLine,newLine)=>{const oldRow=addPaneRow(oldTable.body,oldLine,oldText,oldType),newRow=addPaneRow(newTable.body,newLine,newText,newType);addVisualRow(oldType==="removed"?(newType==="inserted"?"mod":"del"):(newType==="inserted"?"add":"context"),[oldRow,newRow]);};' +
			'for(let index=0;index<data.lines.length;){const line=data.lines[index];if(line.type==="context"){addSplitRow(line.content,line.content,"","",line.oldLine,line.newLine);index++;continue;}' +
			'let end=index;const removed=[],inserted=[];while(end<data.lines.length&&data.lines[end].type!=="context"){if(data.lines[end].type==="del")removed.push(data.lines[end]);else inserted.push(data.lines[end]);end++;}' +
			'for(let offset=0;offset<Math.max(removed.length,inserted.length);offset++){const oldLine=removed[offset],newLine=inserted[offset];addSplitRow(oldLine?oldLine.content:"",newLine?newLine.content:"",oldLine?"removed":"cell-empty",newLine?"inserted":"cell-empty",oldLine?oldLine.oldLine:null,newLine?newLine.newLine:null);}index=end;}' +
			'viewer.appendChild(split);let syncingScroll=false;const syncScroll=(source,target)=>{if(syncingScroll||target.scrollLeft===source.scrollLeft)return;syncingScroll=true;target.scrollLeft=source.scrollLeft;requestAnimationFrame(()=>{syncingScroll=false;});};' +
			'oldPane.addEventListener("scroll",()=>syncScroll(oldPane,newPane));newPane.addEventListener("scroll",()=>syncScroll(newPane,oldPane));finishDiff();}' +
			'function renderFolderChanges(data){resetDiffNavigation();viewer.replaceChildren();document.getElementById("diffCommit").textContent=shortHash(data.commit.hash);' +
			'document.getElementById("diffAuthor").textContent=data.commit.author+" · "+new Date(data.commit.date*1000).toLocaleString();document.getElementById("diffMessage").textContent="";document.getElementById("diffSubtitle").textContent=data.description;' +
			'if(data.fullMessage){const message=document.createElement("div");message.className="folderCommitMessage";message.textContent=data.fullMessage;viewer.appendChild(message);}' +
			'if(data.fileChanges.length===0){const empty=document.createElement("div");empty.className="folderCommitMessage";empty.textContent="No files changed in this folder.";viewer.appendChild(empty);return;}' +
			'const table=document.createElement("table");table.className="folderChangesTable";const columns=document.createElement("colgroup");columns.innerHTML="<col class=\\"statusColumn\\"><col><col class=\\"linesColumn\\"><col class=\\"historyColumn\\">";table.appendChild(columns);' +
			'const head=document.createElement("thead");head.innerHTML="<tr><th>Status</th><th>File</th><th>Lines</th><th>History</th></tr>";table.appendChild(head);const body=document.createElement("tbody");table.appendChild(body);' +
			'data.fileChanges.forEach(change=>{const filePath=change.type==="D"?change.oldFilePath:change.newFilePath;const displayPath=change.type==="R"&&change.oldFilePath!==change.newFilePath?change.oldFilePath+" → "+change.newFilePath:filePath;' +
			'const row=document.createElement("tr");const statusCell=document.createElement("td");statusCell.className="statusCell";const badge=document.createElement("span");badge.className="folderStatus status-"+change.type;badge.textContent=change.type;statusCell.appendChild(badge);row.appendChild(statusCell);' +
			'const pathCell=document.createElement("td");pathCell.className="filePathCell";pathCell.textContent=displayPath;row.appendChild(pathCell);const linesCell=document.createElement("td");linesCell.className="linesCell";linesCell.textContent="+"+(change.additions===null?"?":change.additions)+" / -"+(change.deletions===null?"?":change.deletions);row.appendChild(linesCell);' +
			'const historyCell=document.createElement("td");historyCell.className="historyCell";const historyButton=document.createElement("button");historyButton.className="folderHistoryButton";historyButton.title="Open File History";historyButton.setAttribute("aria-label","Open File History for "+filePath);historyButton.textContent="↶";' +
			'historyButton.addEventListener("click",event=>{event.stopPropagation();vscode.postMessage({command:"openFolderFileHistory",mode:"working",filePath:filePath});});historyCell.appendChild(historyButton);row.appendChild(historyCell);' +
			'row.addEventListener("click",()=>vscode.postMessage({command:"openFolderFileDiff",mode:mode,commitHash:targetHash,baseHash:baseHash,targetHash:targetHash,filePath:filePath}));body.appendChild(row);});viewer.appendChild(table);}' +
			'window.addEventListener("message",event=>{const data=event.data;if(data.command!=="renderDiff"||data.requestId!==requestId)return;document.getElementById("diffError").classList.toggle("hidden",!data.error);' +
			'if(data.error){lastDiffData=null;resetDiffNavigation();viewer.replaceChildren();document.getElementById("diffError").textContent=data.error;document.getElementById("diffSubtitle").textContent="Unable to load diff";return;}lastDiffData=data;if(isDirectory)renderFolderChanges(data);else renderDiff(data);});' +
			'requestDiff("working","",selectedCommit);</script></body></html>';
	}

	private async renderDiff(message: FileHistoryViewMessage) {
		const requestId = message.requestId;
		try {
			if (this.isDirectory) {
				await this.renderFolderChanges(message, requestId);
				return;
			}
			const targetHash = message.targetHash || message.commitHash || '';
			let displayCommit: GitCommit | undefined;
			let oldContent: string;
			let newContent: string;
			let description: string;

			if (message.mode === 'compare') {
				const baseHash = message.baseHash || '';
				const baseIndex = this.commits.findIndex(commit => commit.hash === baseHash);
				const targetIndex = this.commits.findIndex(commit => commit.hash === targetHash);
				if (baseIndex === -1 || targetIndex === -1 || baseIndex === targetIndex) {
					throw new Error('Select two different commits in this file history to compare.');
				}
				const olderHash = baseIndex > targetIndex ? baseHash : targetHash;
				const newerHash = olderHash === baseHash ? targetHash : baseHash;
				oldContent = await this.getCommitContent(olderHash);
				newContent = await this.getCommitContent(newerHash);
				displayCommit = this.commits[Math.min(baseIndex, targetIndex)];
				description = 'Comparing ' + olderHash.substring(0, 8) + ' ↔ ' + newerHash.substring(0, 8);
			} else {
				const commitIndex = this.commits.findIndex(commit => commit.hash === targetHash);
				if (commitIndex === -1) throw new Error('Unable to find the selected commit in the file history.');
				displayCommit = this.commits[commitIndex];
				if (message.mode === 'previous') {
					const previousCommit = this.commits[commitIndex + 1];
					oldContent = previousCommit === undefined ? '' : await this.getCommitContent(previousCommit.hash);
					newContent = await this.getCommitContent(displayCommit.hash);
					description = previousCommit === undefined
						? 'Added in ' + displayCommit.hash.substring(0, 8)
						: 'Comparing with previous commit';
				} else {
					oldContent = await this.getCommitContent(displayCommit.hash);
					newContent = await this.getWorkingContent();
					description = 'Comparing ' + displayCommit.hash.substring(0, 8) + ' ↔ Working Tree';
				}
			}

			if (displayCommit === undefined) throw new Error('Unable to find the commit details for the selected revision.');
			const whitespaceMode = message.whitespaceMode || this.defaultWhitespaceMode;
			const diff = computeLineDiff(oldContent, newContent, whitespaceMode);
			this.panel.webview.postMessage({
				command: 'renderDiff',
				requestId: requestId,
				lines: diff.lines,
				additions: diff.additions,
				deletions: diff.deletions,
				identical: diff.identical,
				whitespaceMode: diff.whitespaceMode,
				commit: {
					hash: displayCommit.hash,
					author: displayCommit.author,
					date: displayCommit.date,
					message: displayCommit.message
				},
				description: description
			});
		} catch (error) {
			this.panel.webview.postMessage({
				command: 'renderDiff',
				requestId: requestId,
				error: error instanceof Error ? error.message : String(error)
			});
		}
	}

	private async renderFolderChanges(message: FileHistoryViewMessage, requestId: number | undefined) {
		const targetHash = message.targetHash || message.commitHash || '';
		let commit: GitCommitDetails;
		let fileChanges: ReadonlyArray<GitFileChange>;
		let description: string;

		if (message.mode === 'compare') {
			const baseHash = message.baseHash || '';
			const baseIndex = this.commits.findIndex(item => item.hash === baseHash);
			const targetIndex = this.commits.findIndex(item => item.hash === targetHash);
			if (baseIndex === -1 || targetIndex === -1 || baseIndex === targetIndex) {
				throw new Error('Select two different commits in this folder history to compare.');
			}
			const olderCommit = this.commits[Math.max(baseIndex, targetIndex)];
			const newerCommit = this.commits[Math.min(baseIndex, targetIndex)];
			const [comparison, details] = await Promise.all([
				this.dataSource.getCommitComparison(this.repo, olderCommit.hash, newerCommit.hash),
				this.dataSource.getCommitDetails(this.repo, newerCommit.hash, newerCommit.parents.length > 0)
			]);
			if (comparison.error !== null) throw new Error(comparison.error);
			if (details.error !== null) throw new Error(details.error);
			if (details.commitDetails === null) throw new Error('Unable to retrieve commit details for ' + newerCommit.hash.substring(0, 8) + '.');
			commit = details.commitDetails;
			fileChanges = comparison.fileChanges;
			description = 'Folder changes between ' + olderCommit.hash.substring(0, 8) + ' ↔ ' + newerCommit.hash.substring(0, 8);
		} else {
			const selectedCommit = this.commits.find(item => item.hash === targetHash);
			if (selectedCommit === undefined) throw new Error('Unable to find the selected commit in this folder history.');
			const details = await this.dataSource.getCommitDetails(this.repo, selectedCommit.hash, selectedCommit.parents.length > 0);
			if (details.error !== null) throw new Error(details.error);
			if (details.commitDetails === null) throw new Error('Unable to retrieve commit details for ' + selectedCommit.hash.substring(0, 8) + '.');
			commit = details.commitDetails;
			fileChanges = commit.fileChanges;
			description = 'Folder changes in ' + selectedCommit.hash.substring(0, 8);
		}

		const filteredFileChanges = fileChanges.filter(change =>
			this.isPathInSelectedFolder(change.oldFilePath) || this.isPathInSelectedFolder(change.newFilePath)
		);
		this.panel.webview.postMessage({
			command: 'renderDiff',
			folderMode: true,
			requestId: requestId,
			fileChanges: filteredFileChanges,
			fullMessage: commit.body,
			commit: {
				hash: commit.hash,
				author: commit.author,
				date: commit.authorDate,
				message: commit.body
			},
			description: description
		});
	}

	private isPathInSelectedFolder(filePath: string): boolean {
		const folderPath = this.filePath.replace(/\\/g, '/').replace(/\/+$/, '');
		const normalizedFilePath = filePath.replace(/\\/g, '/');
		return folderPath === '' || normalizedFilePath === folderPath || normalizedFilePath.startsWith(folderPath + '/');
	}

	private async openFolderFileDiff(message: FileHistoryViewMessage) {
		const filePath = message.filePath;
		if (filePath === undefined || !this.isPathInSelectedFolder(filePath)) return;
		const targetHash = message.targetHash || message.commitHash || '';
		let error: string | null;
		if (message.mode === 'compare') {
			if (message.baseHash === undefined) return;
			error = await viewFileDiffBetweenCommits(this.repo, filePath, message.baseHash, targetHash, this.dataSource, vscode.ViewColumn.Active);
		} else {
			error = await viewFileDiffWithPreviousCommit(this.repo, filePath, targetHash, this.dataSource, vscode.ViewColumn.Active);
		}
		if (error !== null) showErrorMessage('Unable to Open Folder File Diff: ' + error);
	}

	private async openFolderFileHistory(message: FileHistoryViewMessage) {
		const filePath = message.filePath;
		if (filePath === undefined || !this.isPathInSelectedFolder(filePath)) return;
		const fileHistory = await this.dataSource.getFileHistoryCommits(this.repo, filePath);
		if (fileHistory.error !== null) {
			showErrorMessage('Unable to Load File History: ' + fileHistory.error);
		} else if (fileHistory.commits.length === 0) {
			showInformationMessage('No file history was found for ' + filePath + '.');
		} else {
			await FileHistoryView.open(this.repo, filePath, null, fileHistory.commits, this.dataSource);
		}
	}

	private async getCommitContent(commitHash: string): Promise<string> {
		const cachedContent = this.fileContentCache.get(commitHash);
		if (cachedContent !== undefined) return cachedContent;
		let content: string;
		try {
			content = await this.dataSource.getCommitFile(this.repo, commitHash, this.filePath);
		} catch (error) {
			if (!isMissingCommitFile(error)) throw error;
			content = '';
		}
		this.fileContentCache.set(commitHash, content);
		return content;
	}

	private async getWorkingContent(): Promise<string> {
		const encoding = getConfig(this.repo).fileEncoding;
		try {
			const contents = await fs.promises.readFile(path.join(this.repo, this.filePath));
			return decode(contents, encodingExists(encoding) ? encoding : 'utf8');
		} catch (error) {
			if (!isFileNotFound(error)) throw error;
			return '';
		}
	}

	private async openExternalDiff(message: FileHistoryViewMessage) {
		const targetHash = message.targetHash || message.commitHash || '';
		let error: string | null;
		if (message.mode === 'compare') {
			if (message.baseHash === undefined) return;
			error = await viewFileDiffBetweenCommits(this.repo, this.filePath, message.baseHash, targetHash, this.dataSource, vscode.ViewColumn.Active);
		} else if (message.mode === 'previous') {
			error = await viewFileDiffWithPreviousCommit(this.repo, this.filePath, targetHash, this.dataSource, vscode.ViewColumn.Active);
		} else {
			error = await viewFileDiffWithWorkingFile(this.repo, this.filePath, targetHash, this.dataSource, vscode.ViewColumn.Active);
		}
		if (error !== null) showErrorMessage('Unable to Open File History Diff: ' + error);
	}
}

function escapeHtml(text: string) {
	return text.replace(/[&<>"']/g, char => ({
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
		'\'': '&#x27;'
	}[char]!));
}

function isFileNotFound(error: unknown): boolean {
	return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isMissingCommitFile(error: unknown): boolean {
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	return /does not exist in|exists on disk, but not in|not a blob/i.test(message);
}

export function computeLineDiff(oldContent: string, newContent: string, whitespaceMode: WhitespaceIgnoreMode = 'none'): DiffResponse {
	const oldLines = oldContent.split(/\r?\n/);
	const newLines = newContent.split(/\r?\n/);
	const lines: DiffLine[] = [];
	const normalizedOldLines = oldLines.map(line => normalizeLineForDiff(line, whitespaceMode));
	const normalizedNewLines = newLines.map(line => normalizeLineForDiff(line, whitespaceMode));

	let start = 0;
	while (start < oldLines.length && start < newLines.length && normalizedOldLines[start] === normalizedNewLines[start]) {
		lines.push({ type: 'context', oldLine: start + 1, newLine: start + 1, content: newLines[start] });
		start++;
	}
	let oldEnd = oldLines.length, newEnd = newLines.length;
	while (oldEnd > start && newEnd > start && normalizedOldLines[oldEnd - 1] === normalizedNewLines[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}

	const middle = myersLineDiff(oldLines, newLines, normalizedOldLines, normalizedNewLines, start, oldEnd, newEnd);
	for (const line of middle) lines.push(line);
	while (oldEnd < oldLines.length) {
		lines.push({ type: 'context', oldLine: oldEnd + 1, newLine: newEnd + 1, content: newLines[newEnd] });
		oldEnd++;
		newEnd++;
	}

	const additions = lines.filter(line => line.type === 'add').length;
	const deletions = lines.filter(line => line.type === 'del').length;
	return {
		lines: lines,
		additions: additions,
		deletions: deletions,
		identical: additions === 0 && deletions === 0,
		whitespaceMode: whitespaceMode
	};
}

function myersLineDiff(oldLines: string[], newLines: string[], oldNormalized: string[], newNormalized: string[], start: number, oldEnd: number, newEnd: number): DiffLine[] {
	const oldLength = oldEnd - start, newLength = newEnd - start;
	const maxD = 10000;
	const fallback = (): DiffLine[] => {
		const result: DiffLine[] = [];
		for (let i = start; i < oldEnd; i++) result.push({ type: 'del', oldLine: i + 1, newLine: null, content: oldLines[i] });
		for (let i = start; i < newEnd; i++) result.push({ type: 'add', oldLine: null, newLine: i + 1, content: newLines[i] });
		return result;
	};
	if (oldLength === 0 || newLength === 0) return fallback();

	// The multiset overlap bounds the number of possible matches, regardless of order.
	const counts = new Map<string, number>();
	for (let i = start; i < oldEnd; i++) counts.set(oldNormalized[i], (counts.get(oldNormalized[i]) || 0) + 1);
	let overlap = 0;
	for (let i = start; i < newEnd; i++) {
		const count = counts.get(newNormalized[i]) || 0;
		if (count > 0) {
			overlap++;
			counts.set(newNormalized[i], count - 1);
		}
	}
	if (oldLength + newLength - 2 * overlap > maxD) return fallback();

	// Each trace row stores the furthest x reached on diagonals -d, -d+2, ..., d.
	const trace: Int32Array[] = [];
	for (let d = 0; d <= Math.min(maxD, oldLength + newLength); d++) {
		const row = new Int32Array(d + 1);
		const previous = trace[d - 1];
		for (let i = 0; i <= d; i++) {
			const k = 2 * i - d;
			let x = d === 0 ? 0 : i === 0 || (i < d && previous[i - 1] < previous[i])
				? previous[i] : previous[i - 1] + 1;
			let y = x - k;
			while (x < oldLength && y < newLength && oldNormalized[start + x] === newNormalized[start + y]) {
				x++;
				y++;
			}
			row[i] = x;
			if (x >= oldLength && y >= newLength) {
				const result: DiffLine[] = [];
				for (let distance = d; distance > 0; distance--) {
					const prev = trace[distance - 1];
					const diagonal = x - y;
					const index = (diagonal + distance) / 2;
					const insertion = index === 0 || (index < distance && prev[index - 1] < prev[index]);
					const prevX = insertion ? prev[index] : prev[index - 1];
					const prevY = prevX - (insertion ? diagonal + 1 : diagonal - 1);
					while (x > prevX && y > prevY) {
						x--;
						y--;
						result.push({ type: 'context', oldLine: start + x + 1, newLine: start + y + 1, content: newLines[start + y] });
					}
					if (insertion) {
						y--;
						result.push({ type: 'add', oldLine: null, newLine: start + y + 1, content: newLines[start + y] });
					} else {
						x--;
						result.push({ type: 'del', oldLine: start + x + 1, newLine: null, content: oldLines[start + x] });
					}
				}
				while (x > 0 && y > 0) {
					x--;
					y--;
					result.push({ type: 'context', oldLine: start + x + 1, newLine: start + y + 1, content: newLines[start + y] });
				}
				return result.reverse();
			}
		}
		trace.push(row);
	}
	return fallback();
}

function normalizeLineForDiff(line: string, mode: WhitespaceIgnoreMode): string {
	if (mode === 'trim') return line.trim();
	if (mode === 'spaceChange') return line.trim().replace(/\s+/g, ' ');
	if (mode === 'all') return line.replace(/\s+/g, '');
	return line;
}
