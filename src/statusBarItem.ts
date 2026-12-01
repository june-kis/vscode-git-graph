import * as vscode from 'vscode';
import { getConfig } from './config';
import { Logger } from './logger';
import { Disposable } from './utils/disposable';
import { Event } from './utils/event';

/**
 * Manages the Git Graph Status Bar Item, which allows users to open the Git Graph View from the Visual Studio Code Status Bar.
 */
export class StatusBarItem extends Disposable {
	private readonly logger: Logger;
	private readonly statusBarItem: vscode.StatusBarItem;
	private isVisible: boolean = false;

	/**
	 * Creates the Git Graph Status Bar Item.
	 * @param logger The Git Graph Logger instance.
	 */
	constructor(onDidChangeConfiguration: Event<vscode.ConfigurationChangeEvent>, logger: Logger) {
		super();
		this.logger = logger;

		const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, -100);
		statusBarItem.text = 'Git Graph';
		statusBarItem.tooltip = 'View Git Graph';
		statusBarItem.command = 'git-graph.view';
		this.statusBarItem = statusBarItem;

		this.registerDisposables(
			onDidChangeConfiguration((event) => {
				if (event.affectsConfiguration('git-graph.showStatusBarItem')) {
					this.refresh();
				}
			}),
			statusBarItem
		);

		this.refresh();
	}

	/**
	 * Show or hide the Status Bar Item according to the configured value of `git-graph.showStatusBarItem`.
	 */
	private refresh() {
		const shouldBeVisible = getConfig().showStatusBarItem;
		if (this.isVisible !== shouldBeVisible) {
			if (shouldBeVisible) {
				this.statusBarItem.show();
				this.logger.log('Showing "Git Graph" Status Bar Item');
			} else {
				this.statusBarItem.hide();
				this.logger.log('Hiding "Git Graph" Status Bar Item');
			}
			this.isVisible = shouldBeVisible;
		}
	}
}
