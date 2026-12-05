import * as fs from 'fs';
import * as vm from 'vm';
import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });

import { DataSource } from '../src/dataSource';
import { FileHistoryView, computeLineDiff } from '../src/fileHistoryView';
import { GitCommit, GitFileChange, GitFileStatus } from '../src/types';
import * as utils from '../src/utils';
import { waitForExpect } from './helpers/expectations';

describe('FileHistoryView', () => {
	const repo = '/path/to/repo';
	const filePath = 'src/file.ts';
	const olderHash = '1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b';
	const newerHash = '2b3c4d5e6f1a2b3c4d5e6f1a2b3c';
	const commits: GitCommit[] = [{
		hash: newerHash,
		parents: [olderHash],
		author: 'New Author',
		email: 'new@example.com',
		date: 1587559258,
		message: 'Updated file',
		heads: [],
		tags: [],
		remotes: [],
		stash: null
	}, {
		hash: olderHash,
		parents: [],
		author: 'Old Author',
		email: 'old@example.com',
		date: 1587559257,
		message: 'Initial commit',
		heads: [],
		tags: [],
		remotes: [],
		stash: null
	}];

	function createDataSource() {
		return {
			getCommitFile: jest.fn().mockImplementation((_repo: string, hash: string) => Promise.resolve(hash === newerHash ? 'new version\n' : 'old version\n'))
		} as unknown as DataSource;
	}

	async function openFileHistory(dataSource: DataSource) {
		await FileHistoryView.open(repo, filePath, newerHash, commits, dataSource);
		const panel = vscode.window.createWebviewPanel.mock.results[0].value;
		return {
			panel: panel,
			receiveMessage: panel.webview.onDidReceiveMessage.mock.calls[0][0]
		};
	}

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('opens a single split-pane Webview and renders the initial working-tree diff', async () => {
		const dataSource = createDataSource();
		jest.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from('working version\n'));

		await FileHistoryView.open(repo, filePath, newerHash, commits, dataSource);

		expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
			'git-graph-file-history',
			'File History: file.ts',
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);
		const panel = vscode.window.createWebviewPanel.mock.results[0].value;
		expect(panel.webview.html).toContain('id="container"');
		expect(panel.webview.html).toContain('id="topPane"');
		expect(panel.webview.html).toContain('id="fhResizer"');
		expect(panel.webview.html).toContain('id="bottomPane"');
		expect(panel.webview.html).toContain('id="compareBar"');
		expect(panel.webview.html).toContain('class="historyTable"');
		expect(panel.webview.html).toContain('.historyTable thead th{position:sticky');
		expect(panel.webview.html).toContain('.colCheck{width:40px;text-align:center}');
		expect(panel.webview.html).toContain('width:18px;height:18px;cursor:pointer;vertical-align:middle;accent-color:var(--vscode-focusBorder)');
		expect(panel.webview.html).toContain('id="singleModeGroup"');
		expect(panel.webview.html).toContain('<div id="diffBodyWrap"><div id="diffBody"></div><div id="diffOverviewRuler" class="hidden" aria-label="Diff overview ruler"></div></div>');
		expect(panel.webview.html).toContain('<div id="diffNavGroup" class="toolbarGroup">');
		expect(panel.webview.html).toContain('<button id="prevDiffButton" title="Previous change (Alt+Up / Shift+F7)" aria-label="Previous change" disabled>');
		expect(panel.webview.html).toContain('<span id="diffNavCounter">0 / 0</span>');
		expect(panel.webview.html).toContain('<button id="nextDiffButton" title="Next change (Alt+Down / F7)" aria-label="Next change" disabled>');
		expect(panel.webview.html).toContain('.diffTable{width:max-content;min-width:100%;border-collapse:collapse;table-layout:auto}');
		expect(panel.webview.html).toContain('.diffTable td{height:1.5em;line-height:1.5em;');
		expect(panel.webview.html).toContain('.diffSplitContainer{display:flex;width:100%;min-height:100%;align-items:stretch}');
		expect(panel.webview.html).toContain('.diffPane{flex:1 1 50%;min-width:0;overflow-x:auto;overflow-y:hidden}');
		expect(panel.webview.html).toContain('.diffPane.oldPane{border-right:1px solid var(--vscode-panel-border)}');
		expect(panel.webview.html).toContain('oldPane.className="diffPane oldPane"');
		expect(panel.webview.html).toContain('newPane.className="diffPane newPane"');
		expect(panel.webview.html).toContain('oldPane.addEventListener("scroll"');
		expect(panel.webview.html).toContain('newPane.addEventListener("scroll"');
		expect(panel.webview.html).toContain('let syncingScroll=false');
		expect(panel.webview.html).not.toContain('.diffTable .code{overflow:visible}');
		expect(panel.webview.html).toContain('id="whitespaceModeSelect"');
		expect(panel.webview.html).toContain('Whitespace: Ignore Trim');
		expect(panel.webview.html).toContain('whitespaceMode:whitespaceMode');
		expect(panel.webview.html).toContain('requestDiff(mode,baseHash,targetHash)');
		expect(panel.webview.html).toContain('data-index="0"');
		expect(panel.webview.html).toContain('Select 1 more commit to compare');
		expect(panel.webview.html).toContain('let singleMode="working"');
		expect(panel.webview.html).toContain('addEventListener("mousedown"');
		expect(panel.webview.html).toContain('addEventListener("mousemove"');
		expect(panel.webview.html).toContain('addEventListener("mouseup"');
		expect(panel.webview.html).toContain('lastDiffData');
		expect(panel.webview.html).toContain('No differences found.');
		expect(panel.webview.html).toContain('cell-empty');
		expect(panel.webview.html).toContain('openExternalDiff');
		expect(panel.webview.html).toContain('requestDiff');
		const script = panel.webview.html.match(/<script nonce="[^"]+">([\s\S]*)<\/script>/);
		if (script === null) throw new Error('File History Webview script was not generated.');
		expect(() => new vm.Script(script[1])).not.toThrow();

		panel.webview.onDidReceiveMessage.mock.calls[0][0]({
			command: 'requestDiff',
			mode: 'working',
			commitHash: newerHash,
			requestId: 1
		});
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 1,
				additions: 1,
				deletions: 1,
				whitespaceMode: 'none',
				commit: expect.objectContaining({ hash: newerHash })
			}));
		});
		expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
	});

	it('uses the diff editor whitespace preference as the initial mode', async () => {
		vscode.mockExtensionSettingReturnValue('ignoreTrimWhitespace', true);
		await FileHistoryView.open(repo, filePath, newerHash, commits, createDataSource());
		const panel = vscode.window.createWebviewPanel.mock.results[0].value;

		expect(panel.webview.html).toContain('const initialWhitespaceMode="trim"');
		expect(panel.webview.html).toContain('whitespaceMode:whitespaceMode');
	});

	it('supports the four whitespace matching modes without changing rendered source lines', () => {
		expect(computeLineDiff('  a=1 \n', 'a=1\n', 'none').identical).toBe(false);

		expect(computeLineDiff('  a=1  \n', 'a=1\n', 'trim').identical).toBe(true);
		expect(computeLineDiff('a  = 1\n', 'a = 1\n', 'trim').identical).toBe(false);

		expect(computeLineDiff('a   =   1\n', 'a = 1\n', 'spaceChange').identical).toBe(true);
		expect(computeLineDiff('a=1\n', 'a = 1\n', 'spaceChange').identical).toBe(false);

		const allWhitespace = computeLineDiff('a=1\n', '  a  =  1  \n', 'all');
		expect(allWhitespace.identical).toBe(true);
		expect(allWhitespace.lines[0]).toEqual(expect.objectContaining({ type: 'context', content: '  a  =  1  ' }));
	});

	it('computes individual changes across large files with correct line numbers', () => {
		const oldLines = Array.from({ length: 1800 }, (_, i) => 'line ' + (i + 1));
		const newLines = oldLines.slice();
		newLines[2] = 'changed top';
		newLines[800] = 'changed middle';
		newLines[1797] = 'changed bottom';
		newLines.splice(1200, 1);
		newLines.splice(400, 0, 'inserted line');

		const diff = computeLineDiff(oldLines.join('\n'), newLines.join('\n'));
		expect(diff).toEqual(expect.objectContaining({ additions: 4, deletions: 4, identical: false }));
		expect(diff.lines.filter(line => line.type !== 'context')).toEqual(expect.arrayContaining([
			{ type: 'del', oldLine: 3, newLine: null, content: 'line 3' },
			{ type: 'add', oldLine: null, newLine: 3, content: 'changed top' },
			{ type: 'add', oldLine: null, newLine: 401, content: 'inserted line' },
			{ type: 'del', oldLine: 801, newLine: null, content: 'line 801' },
			{ type: 'add', oldLine: null, newLine: 802, content: 'changed middle' },
			{ type: 'del', oldLine: 1201, newLine: null, content: 'line 1201' },
			{ type: 'del', oldLine: 1798, newLine: null, content: 'line 1798' },
			{ type: 'add', oldLine: null, newLine: 1798, content: 'changed bottom' }
		]));
		const oldSide = diff.lines.filter(line => line.type !== 'add');
		const newSide = diff.lines.filter(line => line.type !== 'del');
		expect(oldSide.map(line => line.oldLine)).toEqual(oldLines.map((_, i) => i + 1));
		expect(newSide.map(line => line.newLine)).toEqual(newLines.map((_, i) => i + 1));
		expect(oldSide.map(line => line.content)).toEqual(oldLines);
		expect(newSide.map(line => line.content)).toEqual(newLines);
	});

	it('keeps new source text and line numbers for large trimmed matches', () => {
		const oldLines = Array.from({ length: 1500 }, (_, i) => '  line ' + (i + 1));
		const newLines = oldLines.map(line => '\t' + line.trim() + '  ');
		newLines[100] = 'changed top';
		newLines[1400] = 'changed bottom';
		newLines.splice(750, 0, 'inserted');
		const diff = computeLineDiff(oldLines.join('\n'), newLines.join('\n'), 'trim');

		expect(diff).toEqual(expect.objectContaining({ additions: 3, deletions: 2, identical: false, whitespaceMode: 'trim' }));
		expect(diff.lines.filter(line => line.type === 'context')).toHaveLength(1498);
		expect(diff.lines).toEqual(expect.arrayContaining([
			{ type: 'context', oldLine: 1, newLine: 1, content: newLines[0] },
			{ type: 'context', oldLine: 751, newLine: 752, content: newLines[751] },
			{ type: 'context', oldLine: 1500, newLine: 1501, content: newLines[1500] }
		]));
		const identical = computeLineDiff(oldLines.join('\n'), oldLines.map(line => '\t' + line.trim()).join('\n'), 'trim');
		expect(identical.identical).toBe(true);
		expect(identical.lines).toHaveLength(1500);
	});

	it('finds shortest diffs and preserves both line sequences with repeated lines', () => {
		const sequences = ['a', 'b'];
		for (let length = 2; length <= 4; length++) {
			for (let bits = 0; bits < 2 ** length; bits++) {
				sequences.push(Array.from({ length: length }, (_, i) => (bits & (1 << i)) === 0 ? 'a' : 'b').join('\n'));
			}
		}
		const cases = sequences.flatMap(oldContent => sequences.map(newContent => [oldContent, newContent]));
		cases.push(['a\nb\nc', 'x\ny\nz'], ['a\nb\nc', 'x\na\nb\nc\ny'], ['x\na\nb\nc\ny', 'a\nb\nc']);
		for (const [oldContent, newContent] of cases) {
			const oldLines = oldContent.split('\n'), newLines = newContent.split('\n');
			const lcs = Array.from({ length: oldLines.length + 1 }, () => new Array<number>(newLines.length + 1).fill(0));
			for (let i = oldLines.length - 1; i >= 0; i--) {
				for (let j = newLines.length - 1; j >= 0; j--) {
					lcs[i][j] = oldLines[i] === newLines[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
				}
			}
			const diff = computeLineDiff(oldContent, newContent);
			expect(diff.additions + diff.deletions).toBe(oldLines.length + newLines.length - 2 * lcs[0][0]);
			expect(diff.lines.filter(line => line.type !== 'add').map(line => line.content)).toEqual(oldLines);
			expect(diff.lines.filter(line => line.type !== 'del').map(line => line.content)).toEqual(newLines);
			expect(diff.lines.filter(line => line.type !== 'add').map(line => line.oldLine)).toEqual(oldLines.map((_, i) => i + 1));
			expect(diff.lines.filter(line => line.type !== 'del').map(line => line.newLine)).toEqual(newLines.map((_, i) => i + 1));
		}
	});

	it('preserves common boundaries when the edit distance exceeds the safety limit', () => {
		const oldLines = ['start', ...Array.from({ length: 5001 }, (_, i) => 'old ' + i), 'end'];
		const newLines = ['start', ...Array.from({ length: 5001 }, (_, i) => 'new ' + i), 'end'];
		const diff = computeLineDiff(oldLines.join('\n'), newLines.join('\n'));

		expect(diff.additions).toBe(5001);
		expect(diff.deletions).toBe(5001);
		expect(diff.lines[0]).toEqual({ type: 'context', oldLine: 1, newLine: 1, content: 'start' });
		expect(diff.lines[diff.lines.length - 1]).toEqual({ type: 'context', oldLine: 5003, newLine: 5003, content: 'end' });
	});

	it('calculates working, previous, and chronologically ordered compare diffs in the extension host', async () => {
		const dataSource = createDataSource();
		const workingContent = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
		jest.spyOn(fs.promises, 'readFile').mockResolvedValue(workingContent);
		vscode.mockExtensionSettingReturnValue('fileEncoding', 'cp1252');
		const { panel, receiveMessage } = await openFileHistory(dataSource);

		receiveMessage({ command: 'requestDiff', mode: 'working', commitHash: newerHash, requestId: 1 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 1,
				additions: 1,
				deletions: 1,
				lines: expect.arrayContaining([
					{ type: 'del', oldLine: 1, newLine: null, content: 'new version' },
					{ type: 'add', oldLine: null, newLine: 1, content: 'café' }
				])
			}));
		});

		receiveMessage({ command: 'requestDiff', mode: 'previous', commitHash: newerHash, requestId: 2 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 2,
				lines: expect.arrayContaining([
					{ type: 'del', oldLine: 1, newLine: null, content: 'old version' },
					{ type: 'add', oldLine: null, newLine: 1, content: 'new version' }
				])
			}));
		});

		receiveMessage({ command: 'requestDiff', mode: 'compare', baseHash: newerHash, targetHash: olderHash, requestId: 3 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 3,
				description: 'Comparing 1a2b3c4d ↔ 2b3c4d5e',
				whitespaceMode: 'none',
				lines: expect.arrayContaining([
					{ type: 'del', oldLine: 1, newLine: null, content: 'old version' },
					{ type: 'add', oldLine: null, newLine: 1, content: 'new version' }
				])
			}));
		});
		expect(dataSource.getCommitFile).toHaveBeenCalledTimes(2);
		expect(dataSource.getCommitFile).toHaveBeenCalledWith(repo, olderHash, filePath);
		expect(dataSource.getCommitFile).toHaveBeenCalledWith(repo, newerHash, filePath);

		receiveMessage({ command: 'requestDiff', mode: 'compare', baseHash: olderHash, targetHash: newerHash, whitespaceMode: 'trim', requestId: 4 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 4,
				whitespaceMode: 'trim'
			}));
		});
		expect(dataSource.getCommitFile).toHaveBeenCalledTimes(2);
	});

	it('uses an empty file for a revision where the path does not exist', async () => {
		const dataSource = createDataSource();
		jest.spyOn(dataSource, 'getCommitFile').mockImplementation((_repo: string, hash: string) =>
			hash === newerHash
				? Promise.reject('fatal: path \'src/file.ts\' does not exist in \'' + hash + '\'')
				: Promise.resolve('old version\n')
		);
		const { panel, receiveMessage } = await openFileHistory(dataSource);

		receiveMessage({ command: 'requestDiff', mode: 'compare', baseHash: olderHash, targetHash: newerHash, requestId: 4 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				requestId: 4,
				additions: 0,
				deletions: 1
			}));
		});
		expect(dataSource.getCommitFile).toHaveBeenCalledTimes(2);
	});

	it('shows folder commit changes filtered to the selected directory and opens compare results', async () => {
		const inFolder: GitFileChange = {
			oldFilePath: 'src/utils/file.ts',
			newFilePath: 'src/utils/file.ts',
			type: GitFileStatus.Modified,
			additions: 3,
			deletions: 1
		};
		const deletedInFolder: GitFileChange = {
			oldFilePath: 'src/utils/removed.ts',
			newFilePath: 'src/utils/removed.ts',
			type: GitFileStatus.Deleted,
			additions: 0,
			deletions: 5
		};
		const outsideFolder: GitFileChange = {
			oldFilePath: 'src/other/file.ts',
			newFilePath: 'src/other/file.ts',
			type: GitFileStatus.Modified,
			additions: 8,
			deletions: 2
		};
		const dataSource = {
			getCommitDetails: jest.fn().mockResolvedValue({
				commitDetails: {
					hash: newerHash,
					parents: [olderHash],
					author: 'New Author',
					authorEmail: 'new@example.com',
					authorDate: 1587559258,
					committer: 'New Author',
					committerEmail: 'new@example.com',
					committerDate: 1587559258,
					signature: null,
					body: 'Full commit message\\nwith details',
					fileChanges: [inFolder, deletedInFolder, outsideFolder]
				},
				error: null
			}),
			getCommitComparison: jest.fn().mockResolvedValue({
				fileChanges: [inFolder, outsideFolder],
				error: null
			}),
			getFileHistoryCommits: jest.fn().mockResolvedValue({ commits: [commits[0]], error: null })
		} as unknown as DataSource;

		await FileHistoryView.open(repo, 'src/utils', newerHash, commits, dataSource, true);

		expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
			'git-graph-file-history',
			'Folder History: utils',
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);
		const panel = vscode.window.createWebviewPanel.mock.results[0].value;
		expect(panel.webview.html).toContain('<div id="diffNavGroup" class="toolbarGroup hidden">');
		expect(panel.webview.html).toContain('<div id="diffOverviewRuler" class="hidden" aria-label="Diff overview ruler"></div>');
		const receiveMessage = panel.webview.onDidReceiveMessage.mock.calls[0][0];
		receiveMessage({ command: 'requestDiff', mode: 'previous', commitHash: newerHash, requestId: 31 });

		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				folderMode: true,
				requestId: 31,
				fullMessage: 'Full commit message\\nwith details',
				fileChanges: [inFolder, deletedInFolder]
			}));
		});
		expect(dataSource.getCommitDetails).toHaveBeenCalledWith(repo, newerHash, true);

		receiveMessage({ command: 'requestDiff', mode: 'compare', baseHash: olderHash, targetHash: newerHash, requestId: 32 });
		await waitForExpect(() => {
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({
				command: 'renderDiff',
				folderMode: true,
				requestId: 32,
				fileChanges: [inFolder]
			}));
		});
		expect(dataSource.getCommitComparison).toHaveBeenCalledWith(repo, olderHash, newerHash);

		const previousDiff = jest.spyOn(utils, 'viewFileDiffWithPreviousCommit').mockResolvedValue(null);
		const compareDiff = jest.spyOn(utils, 'viewFileDiffBetweenCommits').mockResolvedValue(null);
		receiveMessage({ command: 'openFolderFileDiff', mode: 'previous', commitHash: newerHash, filePath: inFolder.newFilePath });
		await waitForExpect(() => {
			expect(previousDiff).toHaveBeenCalledWith(repo, inFolder.newFilePath, newerHash, dataSource, vscode.ViewColumn.Active);
		});
		receiveMessage({ command: 'openFolderFileDiff', mode: 'compare', baseHash: olderHash, targetHash: newerHash, filePath: inFolder.newFilePath });
		await waitForExpect(() => {
			expect(compareDiff).toHaveBeenCalledWith(repo, inFolder.newFilePath, olderHash, newerHash, dataSource, vscode.ViewColumn.Active);
		});

		const openFileHistory = jest.spyOn(FileHistoryView, 'open').mockResolvedValueOnce(undefined);
		receiveMessage({ command: 'openFolderFileHistory', mode: 'working', filePath: inFolder.newFilePath });
		await waitForExpect(() => {
			expect(openFileHistory).toHaveBeenCalledWith(repo, inFolder.newFilePath, null, [commits[0]], dataSource);
		});
	});

	it('clears cached commit contents when the Webview panel is disposed', async () => {
		const dataSource = createDataSource();
		jest.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from('working version\n'));
		const { panel, receiveMessage } = await openFileHistory(dataSource);
		receiveMessage({ command: 'requestDiff', mode: 'working', commitHash: newerHash, requestId: 5 });
		await waitForExpect(() => expect(dataSource.getCommitFile).toHaveBeenCalledTimes(1));

		panel.onDidDispose.mock.calls[0][0]();
		receiveMessage({ command: 'requestDiff', mode: 'working', commitHash: newerHash, requestId: 6 });
		await waitForExpect(() => expect(dataSource.getCommitFile).toHaveBeenCalledTimes(2));
	});

	it('opens a VS Code Diff only after receiving openExternalDiff', async () => {
		const dataSource = createDataSource();
		const openDiff = jest.spyOn(utils, 'viewFileDiffWithWorkingFile').mockResolvedValue(null);
		const { receiveMessage } = await openFileHistory(dataSource);

		receiveMessage({ command: 'openExternalDiff', mode: 'working', commitHash: newerHash });
		await waitForExpect(() => {
			expect(openDiff).toHaveBeenCalledWith(repo, filePath, newerHash, dataSource, vscode.ViewColumn.Active);
		});
	});
});
