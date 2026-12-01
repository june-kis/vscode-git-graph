import * as path from 'path';
import * as vscode from 'vscode';
import { DataSource } from './dataSource';
import { GitCommit } from './types';
import { getNonce, showErrorMessage, viewFileDiffBetweenCommits, viewFileDiffWithPreviousCommit, viewFileDiffWithWorkingFile } from './utils';
import { Disposable } from './utils/disposable';

interface FileHistoryViewMessage {
	command: 'showWorkingDiff' | 'showPreviousDiff' | 'showCommitRangeDiff' | 'toggleDiffLayout';
	commitHash?: string;
	commitHashes?: ReadonlyArray<string>;
}

/**
 * Displays a file's commit history separately from the main Git Graph view.
 */
export class FileHistoryView extends Disposable {
	private readonly panel: vscode.WebviewPanel;
	private readonly repo: string;
	private readonly filePath: string;
	private readonly commits: ReadonlyArray<GitCommit>;
	private readonly dataSource: DataSource;
	private readonly defaultDiffLayoutSideBySide: boolean;
	private diffLayoutSideBySide: boolean;
	private diffViewColumn: vscode.ViewColumn | undefined;

	private constructor(repo: string, filePath: string, selectedCommitHash: string, commits: ReadonlyArray<GitCommit>, dataSource: DataSource) {
		super();
		this.repo = repo;
		this.filePath = filePath;
		this.commits = commits;
		this.dataSource = dataSource;
		this.defaultDiffLayoutSideBySide = vscode.workspace.getConfiguration('diffEditor').get('renderSideBySide', true);
		this.diffLayoutSideBySide = this.defaultDiffLayoutSideBySide;
		this.panel = vscode.window.createWebviewPanel(
			'git-graph-file-history',
			'File History: ' + path.basename(filePath),
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);
		this.panel.webview.html = this.getHtml(selectedCommitHash);

		this.registerDisposables(
			this.panel.onDidDispose(() => this.dispose()),
			this.panel.webview.onDidReceiveMessage((message: FileHistoryViewMessage) => {
				if (message.command === 'showWorkingDiff') {
					if (message.commitHash !== undefined) this.showWorkingDiff(message.commitHash);
				} else if (message.command === 'showPreviousDiff') {
					if (message.commitHash !== undefined) this.showPreviousDiff(message.commitHash);
				} else if (message.command === 'showCommitRangeDiff') {
					if (message.commitHashes !== undefined && message.commitHashes.length === 2) {
						this.showCommitRangeDiff(message.commitHashes[0], message.commitHashes[1]);
					}
				} else if (message.command === 'toggleDiffLayout') {
					this.toggleDiffLayout();
				}
			}),
			this.panel
		);
	}

	public static async open(repo: string, filePath: string, selectedCommitHash: string | null, commits: ReadonlyArray<GitCommit>, dataSource: DataSource) {
		const selectedCommit = (selectedCommitHash !== null ? commits.find(commit => commit.hash === selectedCommitHash) : undefined) || commits[0];
		if (selectedCommit === undefined) {
			showErrorMessage('Unable to Load File History: no commits were returned for ' + filePath + '.');
			return;
		}

		const view = new FileHistoryView(repo, filePath, selectedCommit.hash, commits, dataSource);
		view.panel.reveal();
		const tabGroups = vscode.window.tabGroups;
		const historyColumn = view.panel.viewColumn || tabGroups.activeTabGroup.viewColumn;
		const columnsBeforeSplit = new Set(tabGroups.all.map(group => group.viewColumn));
		const splitError = await vscode.commands.executeCommand('workbench.action.splitEditorDown').then(
			() => null,
			(error: unknown) => error instanceof Error ? error.message : String(error)
		);
		if (splitError !== null) {
			showErrorMessage('Unable to place the file history and Diff in vertically split views: ' + splitError);
			view.dispose();
			return;
		}
		const diffGroup = tabGroups.all.find(group => group.viewColumn !== historyColumn && !columnsBeforeSplit.has(group.viewColumn));
		if (diffGroup === undefined) {
			showErrorMessage('Unable to find the lower editor group for the file history Diff.');
			view.dispose();
			return;
		}
		view.diffViewColumn = diffGroup.viewColumn;
		await view.showWorkingDiff(selectedCommit.hash);
	}

	private getHtml(selectedCommitHash: string) {
		const nonce = getNonce();
		const rows = this.commits.map((commit) => {
			const hash = escapeHtml(commit.hash);
			const shortHash = escapeHtml(commit.hash.substring(0, 8));
			const message = escapeHtml(commit.message);
			const author = escapeHtml(commit.author);
			const date = escapeHtml(new Date(commit.date * 1000).toLocaleString());
			return '<li class="commitRow' + (commit.hash === selectedCommitHash ? ' selected' : '') + '">' +
				'<input class="compareCheckbox" type="checkbox" data-hash="' + hash + '" aria-label="Select ' + shortHash + ' for comparison">' +
				'<button class="commitButton" data-hash="' + hash + '" title="' + hash + '">' +
				'<span class="commitMessage">' + message + '</span>' +
				'<span class="commitMetadata">' + shortHash + ' · ' + author + ' · ' + date + '</span>' +
				'</button><button class="previousDiffButton" data-hash="' + hash + '" title="Compare with Previous Commit">Previous Diff</button>' +
				'</li>';
		}).join('');

		return '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">' +
			'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'nonce-' + nonce + '\'">' +
			'<meta name="viewport" content="width=device-width, initial-scale=1.0">' +
			'<title>File History</title><style>' +
			'body{padding:0 16px;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}' +
			'.historyHeader{display:flex;align-items:center;justify-content:space-between;gap:12px}h1{font-size:1.35em;font-weight:500;margin:16px 0 4px}p{color:var(--vscode-descriptionForeground)}' +
			'ul{list-style:none;padding:0;margin:16px 0}.commitRow{display:flex;gap:8px;margin:6px 0;border:1px solid var(--vscode-panel-border)}.compareCheckbox{align-self:center;margin:0 6px}' +
			'.commitRow.selected{border-color:var(--vscode-focusBorder)}button{font:inherit;color:inherit;background:var(--vscode-button-secondaryBackground);border:0;cursor:pointer}' +
			'button:hover{background:var(--vscode-button-secondaryHoverBackground)}.commitButton{flex:1;text-align:left;padding:9px 10px;min-width:0}' +
			'.commitMessage,.commitMetadata{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.commitMetadata{margin-top:4px;font-size:.9em;color:var(--vscode-descriptionForeground)}' +
			'.previousDiffButton{padding:0 10px;border-left:1px solid var(--vscode-panel-border)}#diffLayoutButton{padding:6px 10px}' +
			'</style></head><body><div class="historyHeader"><h1>File History</h1><button id="diffLayoutButton">' + (this.diffLayoutSideBySide ? 'Show Inline Diff' : 'Show Side-by-Side Diff') + '</button></div><p>' + escapeHtml(this.filePath) + ' · Select a revision to compare it with the working folder, or select two revisions to compare them.</p><p id="compareSelection">Choose two revisions to compare.</p>' +
			'<ul>' + rows + '</ul><script nonce="' + nonce + '">' +
			'const vscode=acquireVsCodeApi();' +
			'const selectRow=button=>{document.querySelectorAll(".commitRow").forEach(row=>row.classList.remove("selected"));button.closest(".commitRow").classList.add("selected");};' +
			'document.querySelectorAll(".commitButton").forEach(button=>button.addEventListener("click",()=>{selectRow(button);vscode.postMessage({command:"showWorkingDiff",commitHash:button.dataset.hash});}));' +
			'document.querySelectorAll(".previousDiffButton").forEach(button=>button.addEventListener("click",()=>{selectRow(button);vscode.postMessage({command:"showPreviousDiff",commitHash:button.dataset.hash});}));' +
			'const selectedForRange=[];const compareSelection=document.getElementById("compareSelection");' +
			'document.querySelectorAll(".compareCheckbox").forEach(checkbox=>checkbox.addEventListener("change",()=>{const hash=checkbox.dataset.hash;const index=selectedForRange.indexOf(hash);if(checkbox.checked&&index===-1){selectedForRange.push(hash);if(selectedForRange.length>2){const removed=selectedForRange.shift();const oldCheckbox=Array.from(document.querySelectorAll(".compareCheckbox")).find(item=>item.dataset.hash===removed);if(oldCheckbox)oldCheckbox.checked=false;}}else if(!checkbox.checked&&index!==-1){selectedForRange.splice(index,1);}compareSelection.textContent=selectedForRange.length===2?"Comparing selected revisions":"Select "+(2-selectedForRange.length)+" more revision"+(selectedForRange.length===1?"":"s");if(selectedForRange.length===2)vscode.postMessage({command:"showCommitRangeDiff",commitHashes:selectedForRange.slice()});}));' +
			'document.getElementById("diffLayoutButton").addEventListener("click",()=>vscode.postMessage({command:"toggleDiffLayout"}));' +
			'window.addEventListener("message",event=>{if(event.data.command==="setDiffLayout"){document.getElementById("diffLayoutButton").textContent=event.data.sideBySide?"Show Inline Diff":"Show Side-by-Side Diff";}});' +
			'</script></body></html>';
	}

	private async showWorkingDiff(commitHash: string) {
		if (!this.commits.some(commit => commit.hash === commitHash)) return;
		const error = await viewFileDiffWithWorkingFile(this.repo, this.filePath, commitHash, this.dataSource, this.diffViewColumn || vscode.ViewColumn.Active);
		if (error !== null) {
			showErrorMessage('Unable to Compare File with Working Folder: ' + error);
		} else {
			await this.applyDiffLayout();
		}
	}

	private async showPreviousDiff(commitHash: string) {
		if (!this.commits.some(commit => commit.hash === commitHash)) return;
		const error = await viewFileDiffWithPreviousCommit(this.repo, this.filePath, commitHash, this.dataSource, this.diffViewColumn || vscode.ViewColumn.Active);
		if (error !== null) {
			showErrorMessage('Unable to Compare with Previous Commit: ' + error);
		} else {
			await this.applyDiffLayout();
		}
	}

	private async showCommitRangeDiff(firstCommitHash: string, secondCommitHash: string) {
		if (!this.commits.some(commit => commit.hash === firstCommitHash) || !this.commits.some(commit => commit.hash === secondCommitHash)) return;
		const error = await viewFileDiffBetweenCommits(this.repo, this.filePath, firstCommitHash, secondCommitHash, this.dataSource, this.diffViewColumn || vscode.ViewColumn.Active);
		if (error !== null) {
			showErrorMessage('Unable to Compare Selected Commits: ' + error);
		} else {
			await this.applyDiffLayout();
		}
	}

	private async applyDiffLayout() {
		if (this.diffLayoutSideBySide === this.defaultDiffLayoutSideBySide) return;
		const error = await vscode.commands.executeCommand('workbench.action.toggleDiffEditorMode').then(
			() => null,
			(reason: unknown) => reason instanceof Error ? reason.message : String(reason)
		);
		if (error !== null) showErrorMessage('Unable to Set the Diff Layout: ' + error);
	}

	private async toggleDiffLayout() {
		const error = await vscode.commands.executeCommand('workbench.action.focusNextGroup').then(
			() => vscode.commands.executeCommand('workbench.action.toggleDiffEditorMode').then(
				() => null,
				(reason: unknown) => reason instanceof Error ? reason.message : String(reason)
			),
			(reason: unknown) => reason instanceof Error ? reason.message : String(reason)
		);
		if (error !== null) {
			showErrorMessage('Unable to Toggle the Diff Layout: ' + error);
			return;
		}

		this.diffLayoutSideBySide = !this.diffLayoutSideBySide;
		this.panel.webview.postMessage({ command: 'setDiffLayout', sideBySide: this.diffLayoutSideBySide });

		const focusError = await vscode.commands.executeCommand('workbench.action.focusPreviousGroup').then(
			() => null,
			(reason: unknown) => reason instanceof Error ? reason.message : String(reason)
		);
		if (focusError !== null) showErrorMessage('Unable to Return to File History: ' + focusError);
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
