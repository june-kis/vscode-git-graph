import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });

import { DataSource } from '../src/dataSource';
import { FileHistoryView } from '../src/fileHistoryView';
import { GitCommit } from '../src/types';
import * as utils from '../src/utils';
import { waitForExpect } from './helpers/expectations';

describe('FileHistoryView', () => {
	it('Should open beside the Git Graph view and compare the selected revision with the working folder', async () => {
		// Setup
		const repo = '/path/to/repo';
		const filePath = 'src/file.ts';
		const commitHash = '1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b';
		const commits: GitCommit[] = [{
			hash: commitHash,
			parents: [],
			author: 'Test Author',
			email: 'test@example.com',
			date: 1587559258,
			message: 'Initial commit',
			heads: [],
			tags: [],
			remotes: [],
			stash: null
		}, {
			hash: '2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c',
			parents: [commitHash],
			author: 'Test Author',
			email: 'test@example.com',
			date: 1587559257,
			message: 'Second commit',
			heads: [],
			tags: [],
			remotes: [],
			stash: null
		}];
		const dataSource = {} as DataSource;
		const historyGroup: { viewColumn: vscode.ViewColumn } = { viewColumn: vscode.ViewColumn.Two };
		const diffGroup: { viewColumn: vscode.ViewColumn } = { viewColumn: vscode.ViewColumn.Three };
		const tabGroups = { all: [historyGroup], activeTabGroup: historyGroup };
		Object.defineProperty(vscode.window, 'tabGroups', { configurable: true, value: tabGroups });
		const spyOnViewFileDiffWithWorkingFile = jest.spyOn(utils, 'viewFileDiffWithWorkingFile').mockResolvedValueOnce(null);
		const spyOnViewFileDiffBetweenCommits = jest.spyOn(utils, 'viewFileDiffBetweenCommits').mockResolvedValueOnce(null);
		vscode.commands.executeCommand.mockImplementationOnce((command: string) => {
			if (command === 'workbench.action.splitEditorDown') tabGroups.all.push(diffGroup);
			return Promise.resolve(undefined);
		});

		// Run
		await FileHistoryView.open(repo, filePath, commitHash, commits, dataSource);

		// Assert
		expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
			'git-graph-file-history',
			'File History: file.ts',
			vscode.ViewColumn.Beside,
			{ enableScripts: true, retainContextWhenHidden: true }
		);
		const panel = vscode.window.createWebviewPanel.mock.results[0].value;
		expect(panel.webview.html).toContain('src/file.ts');
		expect(panel.webview.html).toContain('Initial commit');
		expect(panel.webview.html).toContain('compareCheckbox');
		expect(panel.webview.html).toContain('diffLayoutButton');
		expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.splitEditorDown');
		expect(spyOnViewFileDiffWithWorkingFile).toHaveBeenCalledWith(repo, filePath, commitHash, dataSource, vscode.ViewColumn.Three);

		// Run
		panel.webview.onDidReceiveMessage.mock.calls[0][0]({
			command: 'showCommitRangeDiff',
			commitHashes: [commitHash, commits[1].hash]
		});

		// Assert
		await waitForExpect(() => {
			expect(spyOnViewFileDiffBetweenCommits).toHaveBeenCalledWith(repo, filePath, commitHash, commits[1].hash, dataSource, vscode.ViewColumn.Three);
		});

		// Run
		vscode.commands.executeCommand.mockResolvedValueOnce(undefined);
		vscode.commands.executeCommand.mockResolvedValueOnce(undefined);
		vscode.commands.executeCommand.mockResolvedValueOnce(undefined);
		panel.webview.onDidReceiveMessage.mock.calls[0][0]({ command: 'toggleDiffLayout' });

		// Assert
		await waitForExpect(() => {
			expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.focusNextGroup');
			expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.toggleDiffEditorMode');
			expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.focusPreviousGroup');
			expect(panel.webview.postMessage).toHaveBeenCalledWith(expect.objectContaining({ command: 'setDiffLayout' }));
		});
	});
});
