const CLASS_GRAPH_VERTEX_ACTIVE = 'graphVertexActive';
const NULL_VERTEX_ID = -1;

const enum BranchCategory {
	Unassigned = -1,
	Main = 0,
	Hotfix = 1,
	Release = 2,
	Develop = 3,
	Feature = 4
}

const BRANCH_MODEL_COLOURS = {
	main: '#3b82f6',
	hotfix: '#ef4444',
	release: '#22c55e',
	develop: '#eab308',
	feature: ['#06b6d4', '#ec4899', '#a855f7', '#f97316', '#14b8a6', '#f43f5e']
};

const MERGE_BRANCH_MSG_REGEX = /^Merge (?:remote-tracking )?branch '(?:[^'\s]+\/)?([^']+)'/i;
const MERGE_PR_MSG_REGEX = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/i;

function classifyBranchName(rawName: string, model: GG.GraphBranchingModel): BranchCategory {
	if (model === GG.GraphBranchingModel.None) return BranchCategory.Unassigned;
	const name = rawName.trim();
	const lower = name.toLowerCase();
	if (lower === 'master' || lower === 'main') return BranchCategory.Main;
	if (model === GG.GraphBranchingModel.GitFlow) {
		if (lower === 'develop' || lower === 'dev' || lower === 'development') return BranchCategory.Develop;
		if (lower.startsWith('hotfix/') || lower.startsWith('hotfix-') || lower.startsWith('fix/')) return BranchCategory.Hotfix;
		if (lower.startsWith('release/') || lower.startsWith('release-')) return BranchCategory.Release;
	}
	return BranchCategory.Feature;
}

function stripRemotePrefix(remoteRef: string, remote: string | null): string {
	if (remote !== null && remoteRef.startsWith(remote + '/')) {
		return remoteRef.substring(remote.length + 1);
	}
	const slashIdx = remoteRef.indexOf('/');
	return slashIdx > -1 ? remoteRef.substring(slashIdx + 1) : remoteRef;
}

function extractMergedBranchName(message: string): string | null {
	const match = MERGE_BRANCH_MSG_REGEX.exec(message) || MERGE_PR_MSG_REGEX.exec(message);
	return match !== null && match[1] ? match[1] : null;
}

/* Types */

interface Point {
	readonly x: number;
	readonly y: number;
}
interface Line {
	readonly p1: Point;
	readonly p2: Point;
	readonly lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
	readonly isMergeArrow?: boolean;
}

interface Pixel {
	x: number;
	y: number;
}
interface PlacedLine {
	readonly p1: Pixel;
	readonly p2: Pixel;
	readonly isCommitted: boolean;
	readonly lockedFirst: boolean; // TRUE => The line is locked to p1, FALSE => The line is locked to p2
	readonly isMergeArrow?: boolean;
}

interface UnavailablePoint {
	readonly connectsTo: VertexOrNull;
	readonly onBranch: Branch;
}

type VertexOrNull = Vertex | null;


/* Branch Class */

class Branch {
	private readonly colour: number;
	private readonly customColour: string | null;
	private end: number = 0;
	private lines: Line[] = [];
	private numUncommitted: number = 0;

	constructor(colour: number, customColour: string | null = null) {
		this.colour = colour;
		this.customColour = customColour;
	}

	public addLine(p1: Point, p2: Point, isCommitted: boolean, lockedFirst: boolean, isMergeArrow: boolean = false) {
		this.lines.push({ p1: p1, p2: p2, lockedFirst: lockedFirst, isMergeArrow: isMergeArrow });
		if (isCommitted) {
			if (p2.x === 0 && p2.y < this.numUncommitted) this.numUncommitted = p2.y;
		} else {
			this.numUncommitted++;
		}
	}


	/* Get / Set */

	public getColour() {
		return this.colour;
	}

	public getStrokeColour(config: GG.GraphConfig) {
		return this.customColour !== null ? this.customColour : config.colours[this.colour % config.colours.length];
	}

	public getEnd() {
		return this.end;
	}

	public setEnd(end: number) {
		this.end = end;
	}


	/* Rendering */

	public draw(svg: SVGElement, config: GG.GraphConfig, expandAt: number, minY: number = -Infinity, maxY: number = Infinity) {
		if (this.lines.length === 0) return;

		let colour = this.getStrokeColour(config), i, x1, y1, x2, y2, lines: PlacedLine[] = [], curPath = '', d = config.grid.y * (config.style === GG.GraphStyle.Angular ? 0.38 : 0.8), line, nextLine;
		const isRail = config.style === GG.GraphStyle.Rail;
		const arrowPaths: { d: string, isCommitted: boolean }[] = [];

		// Convert branch lines into pixel coordinates, respecting expanded commit extensions
		for (i = 0; i < this.lines.length; i++) {
			line = this.lines[i];
			x1 = line.p1.x * config.grid.x + config.grid.offsetX; y1 = line.p1.y * config.grid.y + config.grid.offsetY;
			x2 = line.p2.x * config.grid.x + config.grid.offsetX; y2 = line.p2.y * config.grid.y + config.grid.offsetY;

			// If a commit is expanded, we need to stretch the graph for the height of the commit details view
			if (expandAt > -1) {
				if (line.p1.y > expandAt) { // If the line starts after the expansion, move the whole line lower
					y1 += config.grid.expandY;
					y2 += config.grid.expandY;
				} else if (line.p2.y > expandAt) { // If the line crosses the expansion
					if (x1 === x2) { // The line is vertical, extend the endpoint past the expansion
						y2 += config.grid.expandY;
					} else if (line.lockedFirst) { // If the line is locked to the first point, the transition stays in its normal position
						lines.push({ p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, isCommitted: i >= this.numUncommitted, lockedFirst: line.lockedFirst, isMergeArrow: line.isMergeArrow }); // Display the normal transition
						lines.push({ p1: { x: x2, y: y1 + config.grid.y }, p2: { x: x2, y: y2 + config.grid.expandY }, isCommitted: i >= this.numUncommitted, lockedFirst: line.lockedFirst }); // Extend the line over the expansion from the transition end point
						continue;
					} else { // If the line is locked to the second point, the transition moves to after the expansion
						lines.push({ p1: { x: x1, y: y1 }, p2: { x: x1, y: y2 - config.grid.y + config.grid.expandY }, isCommitted: i >= this.numUncommitted, lockedFirst: line.lockedFirst }); // Extend the line over the expansion to the new transition start point
						y1 += config.grid.expandY; y2 += config.grid.expandY;
					}
				}
			}
			lines.push({ p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, isCommitted: i >= this.numUncommitted, lockedFirst: line.lockedFirst, isMergeArrow: line.isMergeArrow });
		}

		// Simplify consecutive lines that are straight by removing the 'middle' point in O(n)
		if (lines.length > 1) {
			let writeIdx = 0;
			for (i = 1; i < lines.length; i++) {
				line = lines[writeIdx];
				nextLine = lines[i];
				if (line.p1.x === line.p2.x && line.p2.x === nextLine.p1.x && nextLine.p1.x === nextLine.p2.x && line.p2.y === nextLine.p1.y && line.isCommitted === nextLine.isCommitted) {
					line.p2.y = nextLine.p2.y;
				} else {
					writeIdx++;
					lines[writeIdx] = nextLine;
				}
			}
			lines.length = writeIdx + 1;
		}

		// Iterate through visible lines, producing and adding the svg paths to the DOM
		let prevDrawnLine: PlacedLine | null = null;
		for (i = 0; i < lines.length; i++) {
			line = lines[i];
			x1 = line.p1.x; y1 = line.p1.y;
			x2 = line.p2.x; y2 = line.p2.y;

			// Skip segments completely outside the viewport clipping window
			if (Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) {
				continue;
			}

			// If the new point belongs to a different path, render the current path and reset it for the new path
			if (curPath !== '' && prevDrawnLine !== null && line.isCommitted !== prevDrawnLine.isCommitted) {
				Branch.drawPath(svg, curPath, prevDrawnLine.isCommitted, colour, config.uncommittedChanges);
				curPath = '';
			}

			if (isRail && x1 !== x2) {
				const dx = x2 - x1;
				const dirX = dx > 0 ? 1 : -1;
				const absDx = Math.abs(dx);
				const absDy = Math.abs(y2 - y1);
				const r = Math.min(5, absDx / 2, absDy / 2);

				if (line.lockedFirst) {
					// Merge-in: horizontal at y1 with optional directional chevron arrow, then rounded corner down to (x2, y2)
					const arrowOffset = line.isMergeArrow && absDx >= 12 ? 7 : 0;
					const startX = x1 + dirX * arrowOffset;
					curPath += 'M' + startX.toFixed(1) + ',' + y1.toFixed(1) +
						'L' + (x2 - dirX * r).toFixed(1) + ',' + y1.toFixed(1) +
						'Q' + x2.toFixed(1) + ',' + y1.toFixed(1) + ' ' + x2.toFixed(1) + ',' + (y1 + r).toFixed(1) +
						'L' + x2.toFixed(1) + ',' + y2.toFixed(1);

					if (arrowOffset > 0) {
						const tipX = x1 + dirX * 6.5;
						const backX = tipX + dirX * 3.5;
						arrowPaths.push({
							d: 'M' + backX.toFixed(1) + ',' + (y1 - 3.2).toFixed(1) + 'L' + tipX.toFixed(1) + ',' + y1.toFixed(1) + 'L' + backX.toFixed(1) + ',' + (y1 + 3.2).toFixed(1),
							isCommitted: line.isCommitted
						});
					}
				} else {
					// Branch-out: vertical down from (x1, y1), rounded corner at y2, then horizontal into (x2, y2)
					if (curPath === '' || (prevDrawnLine !== null && (x1 !== prevDrawnLine.p2.x || y1 !== prevDrawnLine.p2.y))) {
						curPath += 'M' + x1.toFixed(1) + ',' + y1.toFixed(1);
					}
					curPath += 'L' + x1.toFixed(1) + ',' + (y2 - r).toFixed(1) +
						'Q' + x1.toFixed(1) + ',' + y2.toFixed(1) + ' ' + (x1 + dirX * r).toFixed(1) + ',' + y2.toFixed(1) +
						'L' + x2.toFixed(1) + ',' + y2.toFixed(1);
				}
				prevDrawnLine = line;
				continue;
			}

			// If the path hasn't been started or the new point belongs to a different path, move to p1
			if (curPath === '' || (prevDrawnLine !== null && (x1 !== prevDrawnLine.p2.x || y1 !== prevDrawnLine.p2.y))) curPath += 'M' + x1.toFixed(0) + ',' + y1.toFixed(1);

			if (x1 === x2) { // If the path is vertical, draw a straight line
				curPath += 'L' + x2.toFixed(0) + ',' + y2.toFixed(1);
			} else { // If the path moves horizontal, draw the appropriate transition
				if (config.style === GG.GraphStyle.Angular) {
					curPath += 'L' + (line.lockedFirst ? (x2.toFixed(0) + ',' + (y2 - d).toFixed(1)) : (x1.toFixed(0) + ',' + (y1 + d).toFixed(1))) + 'L' + x2.toFixed(0) + ',' + y2.toFixed(1);
				} else {
					curPath += 'C' + x1.toFixed(0) + ',' + (y1 + d).toFixed(1) + ' ' + x2.toFixed(0) + ',' + (y2 - d).toFixed(1) + ' ' + x2.toFixed(0) + ',' + y2.toFixed(1);
				}
			}
			prevDrawnLine = line;
		}

		if (curPath !== '' && prevDrawnLine !== null) {
			Branch.drawPath(svg, curPath, prevDrawnLine.isCommitted, colour, config.uncommittedChanges); // Draw the remaining path
		}

		for (i = 0; i < arrowPaths.length; i++) {
			const arrow = svg.appendChild(document.createElementNS(SVG_NAMESPACE, 'path'));
			arrow.setAttribute('class', 'mergeArrow');
			arrow.setAttribute('d', arrowPaths[i].d);
			arrow.setAttribute('stroke', arrowPaths[i].isCommitted ? colour : '#808080');
		}
	}

	private static drawPath(svg: SVGElement, path: string, isCommitted: boolean, colour: string, uncommittedChanges: GG.GraphUncommittedChangesStyle) {
		const shadow = svg.appendChild(document.createElementNS(SVG_NAMESPACE, 'path')), line = svg.appendChild(document.createElementNS(SVG_NAMESPACE, 'path'));
		shadow.setAttribute('class', 'shadow');
		shadow.setAttribute('d', path);
		line.setAttribute('class', 'line');
		line.setAttribute('d', path);
		line.setAttribute('stroke', isCommitted ? colour : '#808080');
		if (!isCommitted && uncommittedChanges === GG.GraphUncommittedChangesStyle.OpenCircleAtTheCheckedOutCommit) {
			line.setAttribute('stroke-dasharray', '2px');
		}
	}
}


/* Vertex Class */

class Vertex {
	public readonly id: number;
	public readonly isStash: boolean;

	private x: number = 0;
	private children: Vertex[] = [];
	private parents: Vertex[] = [];
	private nextParent: number = 0;
	private onBranch: Branch | null = null;
	private isCommitted: boolean = true;
	private isCurrent: boolean = false;
	private nextX: number = 0;
	private connections: UnavailablePoint[] = [];

	constructor(id: number, isStash: boolean) {
		this.id = id;
		this.isStash = isStash;
	}


	/* Children */

	public addChild(vertex: Vertex) {
		this.children.push(vertex);
	}

	public getChildren(): ReadonlyArray<Vertex> {
		return this.children;
	}


	/* Parents */

	public addParent(vertex: Vertex) {
		this.parents.push(vertex);
	}

	public getParents(): ReadonlyArray<Vertex> {
		return this.parents;
	}

	public hasParents() {
		return this.parents.length > 0;
	}

	public getNextParent(): Vertex | null {
		if (this.nextParent < this.parents.length) return this.parents[this.nextParent];
		return null;
	}

	public getLastParent(): Vertex | null {
		if (this.nextParent < 1) return null;
		return this.parents[this.nextParent - 1];
	}

	public registerParentProcessed() {
		this.nextParent++;
	}

	public isMerge() {
		return this.parents.length > 1;
	}


	/* Branch */

	public addToBranch(branch: Branch, x: number) {
		if (this.onBranch === null) {
			this.onBranch = branch;
			this.x = x;
		}
	}

	public isNotOnBranch() {
		return this.onBranch === null;
	}

	public isOnThisBranch(branch: Branch) {
		return this.onBranch === branch;
	}

	public getBranch() {
		return this.onBranch;
	}


	/* Point */

	public getPoint(): Point {
		return { x: this.x, y: this.id };
	}

	public getNextPoint(minX: number = 0): Point {
		if (minX <= 0) {
			while (typeof this.connections[this.nextX] !== 'undefined') this.nextX++;
			return { x: this.nextX, y: this.id };
		}
		let x = minX;
		while (typeof this.connections[x] !== 'undefined') x++;
		return { x: x, y: this.id };
	}

	public getMaxX(): number {
		return Math.max(this.nextX, this.connections.length);
	}

	public getPointConnectingTo(vertex: VertexOrNull, onBranch: Branch) {
		for (let i = 0; i < this.connections.length; i++) {
			if (typeof this.connections[i] !== 'undefined' && this.connections[i].connectsTo === vertex && this.connections[i].onBranch === onBranch) {
				return { x: i, y: this.id };
			}
		}
		return null;
	}
	public registerUnavailablePoint(x: number, connectsToVertex: VertexOrNull, onBranch: Branch) {
		if (typeof this.connections[x] === 'undefined') {
			this.connections[x] = { connectsTo: connectsToVertex, onBranch: onBranch };
			if (x === this.nextX) {
				while (typeof this.connections[this.nextX] !== 'undefined') this.nextX++;
			}
		}
	}


	/* Get / Set State */

	public getColour() {
		return this.onBranch !== null ? this.onBranch.getColour() : 0;
	}

	public getColourHex(config: GG.GraphConfig) {
		return this.onBranch !== null ? this.onBranch.getStrokeColour(config) : config.colours[0];
	}

	public getIsCommitted() {
		return this.isCommitted;
	}

	public setNotCommitted() {
		this.isCommitted = false;
	}

	public setCurrent() {
		this.isCurrent = true;
	}


	/* Rendering */

	public draw(svg: SVGElement, config: GG.GraphConfig, expandOffset: boolean) {
		if (this.onBranch === null) return;

		const isRail = config.style === GG.GraphStyle.Rail;
		const colour = this.isCommitted ? this.onBranch.getStrokeColour(config) : '#808080';
		const cx = (this.x * config.grid.x + config.grid.offsetX).toString();
		const cy = (this.id * config.grid.y + config.grid.offsetY + (expandOffset ? config.grid.expandY : 0)).toString();

		if (isRail) {
			const halo = document.createElementNS(SVG_NAMESPACE, 'circle');
			halo.setAttribute('cx', cx);
			halo.setAttribute('cy', cy);
			halo.setAttribute('r', '6.5');
			halo.setAttribute('class', 'vertexHalo');
			svg.appendChild(halo);
		}

		const circle = document.createElementNS(SVG_NAMESPACE, 'circle');
		circle.dataset.id = this.id.toString();
		circle.setAttribute('cx', cx);
		circle.setAttribute('cy', cy);
		circle.setAttribute('r', isRail ? '3.8' : '4');
		if (this.isCurrent) {
			circle.setAttribute('class', 'current');
			circle.setAttribute('stroke', colour);
		} else if (isRail && this.isMerge() && !this.isStash) {
			circle.setAttribute('class', 'merge');
			circle.setAttribute('stroke', colour);
		} else {
			circle.setAttribute('fill', colour);
		}
		svg.appendChild(circle);

		if (this.isStash && !this.isCurrent) {
			circle.setAttribute('r', '4.5');
			circle.setAttribute('class', 'stashOuter');
			const innerCircle = document.createElementNS(SVG_NAMESPACE, 'circle');
			innerCircle.setAttribute('cx', cx);
			innerCircle.setAttribute('cy', cy);
			innerCircle.setAttribute('r', '2');
			innerCircle.setAttribute('class', 'stashInner');
			svg.appendChild(innerCircle);
		}
	}
}


/* Graph Class */

class Graph {
	private readonly config: GG.GraphConfig;
	private readonly muteConfig: GG.MuteCommitsConfig;
	private vertices: Vertex[] = [];
	private branches: Branch[] = [];
	private availableColours: number[] = [];
	private maxWidth: number = -1;

	private commits: ReadonlyArray<GG.GitCommit> = [];
	private commitHead: string | null = null;
	private commitLookup: { [hash: string]: number } = {};
	private onlyFollowFirstParent: boolean = false;
	private expandedCommitIndex: number = -1;

	private readonly viewElem: HTMLElement;
	private readonly contentElem: HTMLElement;
	private readonly svg: SVGElement;
	private readonly maskRect: SVGRectElement;
	private readonly gradientStop1: SVGStopElement;
	private readonly gradientStop2: SVGStopElement;
	private group: SVGGElement | null = null;

	private tooltipId: number = -1;
	private tooltipElem: HTMLElement | null = null;
	private tooltipTimeout: NodeJS.Timeout | null = null;
	private tooltipVertex: HTMLElement | null = null;

	private lastExpandedCommit: ExpandedCommit | null = null;
	private renderedMinY: number = -Infinity;
	private renderedMaxY: number = Infinity;
	private scrollRenderRafId: number | null = null;

	private vertexCategories: BranchCategory[] = [];
	private hasAuxGitFlowBranch: boolean = false;
	private featureColourIndex: number = 0;

	constructor(id: string, viewElem: HTMLElement, config: GG.GraphConfig, muteConfig: GG.MuteCommitsConfig) {
		this.viewElem = viewElem;
		this.config = config;
		this.muteConfig = muteConfig;

		const elem = document.getElementById(id)!;
		this.contentElem = elem.parentElement!;
		this.svg = document.createElementNS(SVG_NAMESPACE, 'svg');
		let defs = this.svg.appendChild(document.createElementNS(SVG_NAMESPACE, 'defs'));

		let linearGradient = defs.appendChild(document.createElementNS(SVG_NAMESPACE, 'linearGradient'));
		linearGradient.setAttribute('id', 'GraphGradient');
		this.gradientStop1 = linearGradient.appendChild(document.createElementNS(SVG_NAMESPACE, 'stop'));
		this.gradientStop1.setAttribute('stop-color', 'white');
		this.gradientStop2 = linearGradient.appendChild(document.createElementNS(SVG_NAMESPACE, 'stop'));
		this.gradientStop2.setAttribute('stop-color', 'black');

		let mask = defs.appendChild(document.createElementNS(SVG_NAMESPACE, 'mask'));
		mask.setAttribute('id', 'GraphMask');
		this.maskRect = mask.appendChild(document.createElementNS(SVG_NAMESPACE, 'rect'));
		this.maskRect.setAttribute('fill', 'url(#GraphGradient)');

		this.setDimensions(0, 0);
		if (this.config.style === GG.GraphStyle.Rail) {
			this.svg.setAttribute('class', 'rail');
		}
		this.svg.addEventListener('mouseover', (e) => this.vertexOver(e));
		this.svg.addEventListener('mouseout', (e) => this.vertexOut(e));
		elem.appendChild(this.svg);
	}


	/* Graph Operations */

	public loadCommits(commits: ReadonlyArray<GG.GitCommit>, commitHead: string | null, commitLookup: { [hash: string]: number }, onlyFollowFirstParent: boolean) {
		if (this.scrollRenderRafId !== null) {
			cancelAnimationFrame(this.scrollRenderRafId);
			this.scrollRenderRafId = null;
		}
		this.commits = commits;
		this.commitHead = commitHead;
		this.commitLookup = commitLookup;
		this.onlyFollowFirstParent = onlyFollowFirstParent;
		this.vertices = [];
		this.branches = [];
		this.availableColours = [];
		this.vertexCategories = [];
		this.hasAuxGitFlowBranch = false;
		this.featureColourIndex = 0;
		if (commits.length === 0) return;

		const nullVertex = new Vertex(NULL_VERTEX_ID, false);
		let i: number, j: number;
		for (i = 0; i < commits.length; i++) {
			this.vertices.push(new Vertex(i, commits[i].stash !== null));
		}
		for (i = 0; i < commits.length; i++) {
			for (j = 0; j < commits[i].parents.length; j++) {
				let parentHash = commits[i].parents[j];
				if (typeof commitLookup[parentHash] === 'number') {
					// Parent is the <commitLookup[parentHash]>th vertex
					this.vertices[i].addParent(this.vertices[commitLookup[parentHash]]);
					this.vertices[commitLookup[parentHash]].addChild(this.vertices[i]);
				} else if (!this.onlyFollowFirstParent || j === 0) {
					// Parent is not one of the vertices of the graph, and the parent isn't being hidden by the onlyFollowFirstParent condition.
					this.vertices[i].addParent(nullVertex);
				}
			}
		}

		if (commits[0].hash === UNCOMMITTED) {
			this.vertices[0].setNotCommitted();
		}

		if (commits[0].hash === UNCOMMITTED && this.config.uncommittedChanges === GG.GraphUncommittedChangesStyle.OpenCircleAtTheUncommittedChanges) {
			this.vertices[0].setCurrent();
		} else if (commitHead !== null && typeof commitLookup[commitHead] === 'number') {
			this.vertices[commitLookup[commitHead]].setCurrent();
		}

		if (this.config.branchingModel !== GG.GraphBranchingModel.None) {
			this.assignBranchCategories();
		}

		i = 0;
		while (i < this.vertices.length) {
			if (this.vertices[i].getNextParent() !== null || this.vertices[i].isNotOnBranch()) {
				this.determinePath(i);
			} else {
				i++;
			}
		}
	}

	public render(expandedCommit: ExpandedCommit | null) {
		this.lastExpandedCommit = expandedCommit;
		this.expandedCommitIndex = expandedCommit !== null ? expandedCommit.index : -1;
		let group = document.createElementNS(SVG_NAMESPACE, 'g'), i, contentWidth = this.getContentWidth();
		group.setAttribute('mask', 'url(#GraphMask)');

		const totalHeight = this.getHeight(expandedCommit);
		const viewHeight = this.viewElem.clientHeight;
		let minY = -Infinity, maxY = Infinity;
		if (viewHeight > 0 && totalHeight > viewHeight * 3) {
			const overscanPx = Math.max(this.config.grid.y * 40, viewHeight);
			minY = Math.max(0, this.viewElem.scrollTop - overscanPx);
			maxY = Math.min(totalHeight, this.viewElem.scrollTop + viewHeight + overscanPx);
		}
		this.renderedMinY = minY;
		this.renderedMaxY = maxY;

		for (i = 0; i < this.branches.length; i++) {
			this.branches[i].draw(group, this.config, this.expandedCommitIndex, minY, maxY);
		}

		for (i = 0; i < this.vertices.length; i++) {
			const expandOffset = expandedCommit !== null && i > expandedCommit.index;
			const cy = i * this.config.grid.y + this.config.grid.offsetY + (expandOffset ? this.config.grid.expandY : 0);
			if (cy < minY - 10 || cy > maxY + 10) continue;
			this.vertices[i].draw(group, this.config, expandOffset);
		}

		if (this.group !== null) this.svg.removeChild(this.group);
		this.svg.appendChild(group);
		this.group = group;
		this.setDimensions(contentWidth, totalHeight);
		this.applyMaxWidth(contentWidth);
		this.closeTooltip();
	}

	public onScroll() {
		if (this.vertices.length === 0 || (this.renderedMinY === -Infinity && this.renderedMaxY === Infinity)) return;
		const viewHeight = this.viewElem.clientHeight;
		if (viewHeight <= 0) return;

		const scrollTop = this.viewElem.scrollTop;
		const margin = Math.max(this.config.grid.y * 10, viewHeight * 0.25);
		const needsUpdate = (this.renderedMinY > 0 && scrollTop < this.renderedMinY + margin) ||
			(scrollTop + viewHeight > this.renderedMaxY - margin && this.renderedMaxY < this.getHeight(this.lastExpandedCommit));

		if (needsUpdate && this.scrollRenderRafId === null) {
			this.scrollRenderRafId = requestAnimationFrame(() => {
				this.scrollRenderRafId = null;
				this.render(this.lastExpandedCommit);
			});
		}
	}


	/* Get */

	public getContentWidth() {
		let x = 0, i, maxX;
		for (i = 0; i < this.vertices.length; i++) {
			maxX = this.vertices[i].getMaxX();
			if (maxX > x) x = maxX;
		}
		return 2 * this.config.grid.offsetX + (x - 1) * this.config.grid.x;
	}

	public getHeight(expandedCommit: ExpandedCommit | null) {
		return this.vertices.length * this.config.grid.y + this.config.grid.offsetY - this.config.grid.y / 2 + (expandedCommit !== null ? this.config.grid.expandY : 0);
	}

	public getVertexColours() {
		let colours = [], i;
		for (i = 0; i < this.vertices.length; i++) {
			colours[i] = this.vertices[i].getColour() % this.config.colours.length;
		}
		return colours;
	}

	public getVertexColourHexes() {
		let colours: string[] = [], i;
		for (i = 0; i < this.vertices.length; i++) {
			colours[i] = this.vertices[i].getColourHex(this.config);
		}
		return colours;
	}

	public getWidthsAtVertices() {
		let widths = [], i;
		for (i = 0; i < this.vertices.length; i++) {
			widths[i] = this.config.grid.offsetX + this.vertices[i].getMaxX() * this.config.grid.x - 2;
		}
		return widths;
	}


	/* Graph Queries */

	/**
	 * Determine whether a commit can be dropped.
	 * @param i Index of the commit to test.
	 * @returns TRUE => Commit can be dropped, FALSE => Commit can't be dropped
	 */
	public dropCommitPossible(i: number) {
		if (!this.vertices[i].hasParents()) {
			return false; // No parents
		}

		const isPossible = (v: Vertex): boolean | null => {
			if (v.isMerge()) {
				// Commit is a merge - fails topological test
				return null;
			}

			let children = v.getChildren();
			if (children.length > 1) {
				// Commit has multiple children - fails topological test
				return null;
			} else if (children.length === 1) {
				const recursivelyPossible = isPossible(children[0]);
				if (recursivelyPossible !== false) {
					// Topological tests failed (recursivelyPossible === NULL), or the HEAD has already been found (recursivelyPossible === TRUE)
					return recursivelyPossible;
				}
			}

			// Check if the current vertex is the HEAD if it has no children, or the HEAD has not been found in its recursive children.
			return this.commits[v.id].hash === this.commitHead;
		};

		return isPossible(this.vertices[i]) || false;
	}

	private getAllChildren(i: number) {
		let visited: { [id: string]: number } = {};
		const rec = (vertex: Vertex) => {
			const idStr = vertex.id.toString();
			if (typeof visited[idStr] !== 'undefined') return;

			visited[idStr] = vertex.id;
			let children = vertex.getChildren();
			for (let i = 0; i < children.length; i++) rec(children[i]);
		};
		rec(this.vertices[i]);
		return Object.keys(visited).map((key) => visited[key]).sort((a, b) => a - b);
	}

	public getMutedCommits(currentHash: string | null) {
		const muted = [];
		for (let i = 0; i < this.commits.length; i++) {
			muted[i] = false;
		}

		// Mute any merge commits if the Extension Setting is enabled
		if (this.muteConfig.mergeCommits) {
			for (let i = 0; i < this.commits.length; i++) {
				if (this.vertices[i].isMerge() && this.commits[i].stash === null) {
					// The commit is a merge, and is not a stash
					muted[i] = true;
				}
			}
		}

		// Mute any commits that are not ancestors of the commit head if the Extension Setting is enabled, and the head commit is in the graph
		if (this.muteConfig.commitsNotAncestorsOfHead && currentHash !== null && typeof this.commitLookup[currentHash] === 'number') {
			let ancestor: boolean[] = [];
			for (let i = 0; i < this.commits.length; i++) {
				ancestor[i] = false;
			}

			// Recursively discover ancestors of commit head
			const rec = (vertex: Vertex) => {
				if (vertex.id === NULL_VERTEX_ID || ancestor[vertex.id]) return;
				ancestor[vertex.id] = true;

				let parents = vertex.getParents();
				for (let i = 0; i < parents.length; i++) rec(parents[i]);
			};
			rec(this.vertices[this.commitLookup[currentHash]]);

			for (let i = 0; i < this.commits.length; i++) {
				if (!ancestor[i] && (this.commits[i].stash === null || typeof this.commitLookup[this.commits[i].stash!.baseHash] !== 'number' || !ancestor[this.commitLookup[this.commits[i].stash!.baseHash]])) {
					// Commit i is not an ancestor of currentHash, or a stash based on an ancestor of currentHash
					muted[i] = true;
				}
			}
		}

		return muted;
	}


	/**
	 * Get the index of the first parent of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the first parent, or -1 if there is no parent.
	 */
	public getFirstParentIndex(i: number) {
		const parents = this.vertices[i].getParents();
		return parents.length > 0
			? parents[0].id
			: -1;
	}

	/**
	 * Get the index of the alternative parent of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the alternative parent, or -1 if there is no parent.
	 */
	public getAlternativeParentIndex(i: number) {
		const parents = this.vertices[i].getParents();
		return parents.length > 1
			? parents[1].id
			: parents.length === 1
				? parents[0].id
				: -1;
	}

	/**
	 * Get the index of the first child of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the first child, or -1 if there is no child.
	 */
	public getFirstChildIndex(i: number) {
		const children = this.vertices[i].getChildren();
		if (children.length > 1) {
			// The vertex has multiple children
			const branch = this.vertices[i].getBranch();
			let childOnSameBranch: Vertex | undefined;
			if (branch !== null && (childOnSameBranch = children.find((child) => child.isOnThisBranch(branch)))) {
				// If a child could be found on the same branch as the vertex
				return childOnSameBranch.id;
			} else {
				// No child could be found on the same branch as the vertex
				return Math.max(...children.map((child) => child.id));
			}
		} else if (children.length === 1) {
			// The vertex has a single child
			return children[0].id;
		} else {
			// The vertex has no children
			return -1;
		}
	}

	/**
	 * Get the index of the alternative child of the commit at the specified index.
	 * @param i The index of the commit.
	 * @returns The index of the alternative child, or -1 if there is no child.
	 */
	public getAlternativeChildIndex(i: number) {
		const children = this.vertices[i].getChildren();
		if (children.length > 1) {
			// The vertex has multiple children
			const branch = this.vertices[i].getBranch();
			let childOnSameBranch: Vertex | undefined;
			if (branch !== null && (childOnSameBranch = children.find((child) => child.isOnThisBranch(branch)))) {
				// If a child could be found on the same branch as the vertex
				return Math.max(...children.filter(child => child !== childOnSameBranch).map((child) => child.id));
			} else {
				// No child could be found on the same branch as the vertex
				const childIndexes = children.map((child) => child.id).sort();
				return childIndexes[childIndexes.length - 2];
			}
		} else if (children.length === 1) {
			// The vertex has a single child
			return children[0].id;
		} else {
			// The vertex has no children
			return -1;
		}
	}


	/* Width Adjustment Methods */

	public limitMaxWidth(maxWidth: number) {
		this.maxWidth = maxWidth;
		this.applyMaxWidth(this.getContentWidth());
	}

	private setDimensions(contentWidth: number, height: number) {
		this.setSvgWidth(contentWidth);
		this.svg.setAttribute('height', height.toString());
		this.maskRect.setAttribute('width', contentWidth.toString());
		this.maskRect.setAttribute('height', height.toString());
	}

	private applyMaxWidth(contentWidth: number) {
		this.setSvgWidth(contentWidth);
		let offset1 = this.maxWidth > -1 ? (this.maxWidth - 12) / contentWidth : 1;
		let offset2 = this.maxWidth > -1 ? this.maxWidth / contentWidth : 1;
		this.gradientStop1.setAttribute('offset', offset1.toString());
		this.gradientStop2.setAttribute('offset', offset2.toString());
	}

	private setSvgWidth(contentWidth: number) {
		let width = this.maxWidth > -1 ? Math.min(contentWidth, this.maxWidth) : contentWidth;
		this.svg.setAttribute('width', width.toString());
	}


	/* Graph Layout Methods */

	private assignBranchCategories() {
		const model = this.config.branchingModel;
		const len = this.vertices.length;
		this.vertexCategories = new Array<BranchCategory>(len).fill(BranchCategory.Unassigned);

		const seedsByPriority: number[][] = [[], [], [], [], []];
		const addSeed = (idx: number, category: BranchCategory) => {
			if (category === BranchCategory.Unassigned || idx < 0 || idx >= len) return;
			seedsByPriority[category].push(idx);
			if (category === BranchCategory.Hotfix || category === BranchCategory.Release) {
				this.hasAuxGitFlowBranch = true;
			}
		};

		// 1. Seed from branch refs (local heads and remotes)
		for (let i = 0; i < this.commits.length; i++) {
			const commit = this.commits[i];
			for (let j = 0; j < commit.heads.length; j++) {
				addSeed(i, classifyBranchName(commit.heads[j], model));
			}
			for (let j = 0; j < commit.remotes.length; j++) {
				addSeed(i, classifyBranchName(stripRemotePrefix(commit.remotes[j].name, commit.remotes[j].remote), model));
			}
		}

		// 2. Seed merged-in branches from merge commit messages (gleisbau heuristic)
		for (let i = 0; i < this.commits.length; i++) {
			const commit = this.commits[i];
			if (commit.parents.length > 1) {
				const mergedName = extractMergedBranchName(commit.message);
				if (mergedName !== null) {
					const secondParentHash = commit.parents[1];
					if (typeof this.commitLookup[secondParentHash] === 'number') {
						addSeed(this.commitLookup[secondParentHash], classifyBranchName(mergedName, model));
					}
				}
			}
		}

		// 3. Propagate along 1st-parent chains in priority order (Main -> Hotfix -> Release -> Develop -> Feature)
		const priorityOrder: BranchCategory[] = [
			BranchCategory.Main,
			BranchCategory.Develop,
			BranchCategory.Release,
			BranchCategory.Hotfix,
			BranchCategory.Feature
		];
		for (let p = 0; p < priorityOrder.length; p++) {
			const category = priorityOrder[p];
			const seeds = seedsByPriority[category];
			for (let s = 0; s < seeds.length; s++) {
				let curIdx = seeds[s];
				while (curIdx >= 0 && curIdx < len && this.vertexCategories[curIdx] === BranchCategory.Unassigned) {
					this.vertexCategories[curIdx] = category;
					const parents = this.vertices[curIdx].getParents();
					if (parents.length === 0 || parents[0].id === NULL_VERTEX_ID) break;
					curIdx = parents[0].id;
				}
			}
		}
	}

	private getMinLaneForCategory(category: BranchCategory): number {
		if (this.config.branchingModel === GG.GraphBranchingModel.None || category === BranchCategory.Unassigned) {
			return 0;
		}
		if (this.config.branchingModel === GG.GraphBranchingModel.Simple) {
			return category === BranchCategory.Main ? 0 : 1;
		}
		// GitFlow: Main(0) -> Hotfix/Release(1) -> Develop(2 or 1) -> Feature(develop + 1)
		const developLane = this.hasAuxGitFlowBranch ? 2 : 1;
		switch (category) {
			case BranchCategory.Main: return 0;
			case BranchCategory.Hotfix:
			case BranchCategory.Release: return 1;
			case BranchCategory.Develop: return developLane;
			case BranchCategory.Feature: return developLane + 1;
			default: return 0;
		}
	}

	private getSemanticColourForCategory(category: BranchCategory): string | null {
		if (this.config.branchingModel === GG.GraphBranchingModel.None) return null;
		switch (category) {
			case BranchCategory.Main: return BRANCH_MODEL_COLOURS.main;
			case BranchCategory.Hotfix: return BRANCH_MODEL_COLOURS.hotfix;
			case BranchCategory.Release: return BRANCH_MODEL_COLOURS.release;
			case BranchCategory.Develop: return BRANCH_MODEL_COLOURS.develop;
			case BranchCategory.Feature:
			default: {
				const colour = BRANCH_MODEL_COLOURS.feature[this.featureColourIndex % BRANCH_MODEL_COLOURS.feature.length];
				this.featureColourIndex++;
				return colour;
			}
		}
	}

	private determinePath(startAt: number) {
		let i = startAt;
		let vertex = this.vertices[i], parentVertex = this.vertices[i].getNextParent(), curVertex;
		const startCategory = this.vertexCategories.length > startAt ? this.vertexCategories[startAt] : BranchCategory.Unassigned;
		const isMergeContinuation = vertex.isMerge() && !vertex.isNotOnBranch();
		const targetCategory = isMergeContinuation && parentVertex !== null && parentVertex.id !== NULL_VERTEX_ID && this.vertexCategories.length > parentVertex.id
			? this.vertexCategories[parentVertex.id]
			: startCategory;
		const minLane = this.getMinLaneForCategory(targetCategory);
		let lastPoint = vertex.isNotOnBranch() ? vertex.getNextPoint(minLane) : vertex.getPoint(), curPoint;

		if (parentVertex !== null && parentVertex.id !== NULL_VERTEX_ID && vertex.isMerge() && !vertex.isNotOnBranch() && !parentVertex.isNotOnBranch()) {
			// Branch is a merge between two vertices already on branches
			let foundPointToParent = false, parentBranch = parentVertex.getBranch()!;
			for (i = startAt + 1; i < this.vertices.length; i++) {
				curVertex = this.vertices[i];
				curPoint = curVertex.getPointConnectingTo(parentVertex, parentBranch); // Check if there is already a point connecting the ith vertex to the required parent
				if (curPoint !== null) {
					foundPointToParent = true; // Parent was found
				} else {
					curPoint = curVertex.getNextPoint(minLane); // Parent couldn't be found, choose the next available point for the vertex
				}
				const isFirstMergeSegment = i === startAt + 1;
				parentBranch.addLine(lastPoint, curPoint, vertex.getIsCommitted(), !foundPointToParent && curVertex !== parentVertex ? lastPoint.x < curPoint.x : true, isFirstMergeSegment);
				curVertex.registerUnavailablePoint(curPoint.x, parentVertex, parentBranch);
				lastPoint = curPoint;

				if (foundPointToParent) {
					vertex.registerParentProcessed();
					break;
				}
			}
		} else {
			// Branch is normal
			let branch = new Branch(this.getAvailableColour(startAt), this.getSemanticColourForCategory(targetCategory));
			vertex.addToBranch(branch, lastPoint.x);
			vertex.registerUnavailablePoint(lastPoint.x, vertex, branch);
			for (i = startAt + 1; i < this.vertices.length; i++) {
				curVertex = this.vertices[i];
				curPoint = parentVertex === curVertex && !parentVertex.isNotOnBranch() ? curVertex.getPoint() : curVertex.getNextPoint(minLane);
				const isFirstMergeSegment = isMergeContinuation && i === startAt + 1;
				branch.addLine(lastPoint, curPoint, vertex.getIsCommitted(), isFirstMergeSegment ? true : lastPoint.x < curPoint.x, isFirstMergeSegment);
				curVertex.registerUnavailablePoint(curPoint.x, parentVertex, branch);
				lastPoint = curPoint;

				if (parentVertex === curVertex) {
					// The parent of <vertex> has been reached, progress <vertex> and <parentVertex> to continue building the branch
					vertex.registerParentProcessed();
					let parentVertexOnBranch = !parentVertex.isNotOnBranch();
					parentVertex.addToBranch(branch, curPoint.x);
					vertex = parentVertex;
					parentVertex = vertex.getNextParent();
					if (parentVertex === null || parentVertexOnBranch) {
						// There are no more parent vertices, or the parent was already on a branch
						break;
					}
				}
			}
			if (i === this.vertices.length && parentVertex !== null && parentVertex.id === NULL_VERTEX_ID) {
				// Vertex is the last in the graph, so no more branch can be formed to the parent
				vertex.registerParentProcessed();
			}
			branch.setEnd(i);
			this.branches.push(branch);
			this.availableColours[branch.getColour()] = i;
		}
	}

	private getAvailableColour(startAt: number) {
		for (let i = 0; i < this.availableColours.length; i++) {
			if (startAt > this.availableColours[i]) {
				return i;
			}
		}
		this.availableColours.push(0);
		return this.availableColours.length - 1;
	}


	/* Vertex Info */

	private vertexOver(event: MouseEvent) {
		if (event.target === null) return;
		const target = <Element>event.target;
		if (target.tagName !== 'circle' || !target.hasAttribute('data-id')) return;
		this.closeTooltip();

		const vertexElem = <HTMLElement>target;
		const id = parseInt(vertexElem.dataset.id!);
		this.tooltipId = id;
		const commitElem = findCommitElemWithId(getCommitElems(), id);
		if (commitElem !== null) commitElem.classList.add(CLASS_GRAPH_VERTEX_ACTIVE);

		if (id < this.commits.length && this.commits[id].hash !== UNCOMMITTED) { // Only show tooltip for commits (not the uncommitted changes)
			this.tooltipTimeout = setTimeout(() => {
				this.tooltipTimeout = null;
				let vertexScreenY = vertexElem.getBoundingClientRect().top + 4; // Get center of the circle
				if (vertexScreenY >= 5 && vertexScreenY <= this.viewElem.clientHeight - 5) {
					// Vertex is completely visible on the screen (not partially off)
					this.tooltipVertex = vertexElem;
					closeDialogAndContextMenu();
					this.showTooltip(id, vertexScreenY);
				}
			}, 100);
		}
	}

	private vertexOut(event: MouseEvent) {
		if (event.target === null) return;
		const target = <Element>event.target;
		if (target.tagName !== 'circle' || !target.hasAttribute('data-id')) return;
		this.closeTooltip();
	}

	private showTooltip(id: number, vertexScreenY: number) {
		if (this.tooltipVertex !== null) {
			this.tooltipVertex.setAttribute('r', this.tooltipVertex.classList.contains('stashOuter') ? '5.5' : '5');
		}

		const children = this.getAllChildren(id);
		let heads: string[] = [], remotes: GG.GitCommitRemote[] = [], stashes: string[] = [], tags: string[] = [], childrenIncludesHead = false;
		for (let i = 0; i < children.length; i++) {
			let commit = this.commits[children[i]];
			for (let j = 0; j < commit.heads.length; j++) heads.push(commit.heads[j]);
			for (let j = 0; j < commit.remotes.length; j++) remotes.push(commit.remotes[j]);
			for (let j = 0; j < commit.tags.length; j++) tags.push(commit.tags[j].name);
			if (commit.stash !== null) stashes.push(commit.stash.selector.substring(5));
			if (commit.hash === this.commitHead) childrenIncludesHead = true;
		}

		const getLimitedRefs = (htmlRefs: string[]) => {
			if (htmlRefs.length > 10) htmlRefs.splice(5, htmlRefs.length - 10, ' ' + ELLIPSIS + ' ');
			return htmlRefs.join('');
		};

		let html = '<div class="graphTooltipTitle">Commit ' + abbrevCommit(this.commits[id].hash) + '</div>';
		if (this.commitHead !== null && typeof this.commitLookup[this.commitHead] === 'number') {
			html += '<div class="graphTooltipSection">This commit is ' + (childrenIncludesHead ? '' : '<b><i>not</i></b> ') + 'included in <span class="graphTooltipRef">HEAD</span></div>';
		}
		if (heads.length > 0 || remotes.length > 0) {
			let branchLabels = getBranchLabels(heads, remotes), htmlRefs: string[] = [];
			branchLabels.heads.forEach((head) => {
				let html = head.remotes.reduce((prev, remote) => prev + '<span class="graphTooltipCombinedRef">' + escapeHtml(remote) + '</span>', '');
				htmlRefs.push('<span class="graphTooltipRef">' + escapeHtml(head.name) + html + '</span>');
			});
			branchLabels.remotes.forEach((remote) => htmlRefs.push('<span class="graphTooltipRef">' + escapeHtml(remote.name) + '</span>'));
			html += '<div class="graphTooltipSection">Branches: ' + getLimitedRefs(htmlRefs) + '</div>';
		}
		if (tags.length > 0) {
			let htmlRefs = tags.map((tag) => '<span class="graphTooltipRef">' + escapeHtml(tag) + '</span>');
			html += '<div class="graphTooltipSection">Tags: ' + getLimitedRefs(htmlRefs) + '</div>';
		}
		if (stashes.length > 0) {
			let htmlRefs = stashes.map((stash) => '<span class="graphTooltipRef">' + escapeHtml(stash) + '</span>');
			html += '<div class="graphTooltipSection">Stashes: ' + getLimitedRefs(htmlRefs) + '</div>';
		}

		const point = this.vertices[id].getPoint(), color = this.config.branchingModel !== GG.GraphBranchingModel.None
			? this.vertices[id].getColourHex(this.config)
			: 'var(--git-graph-color' + (this.vertices[id].getColour() % this.config.colours.length) + ')';
		const anchor = document.createElement('div'), pointer = document.createElement('div'), content = document.createElement('div'), shadow = document.createElement('div');
		const pixel: Pixel = {
			x: point.x * this.config.grid.x + this.config.grid.offsetX,
			y: point.y * this.config.grid.y + this.config.grid.offsetY + (this.expandedCommitIndex > -1 && id > this.expandedCommitIndex ? this.config.grid.expandY : 0)
		};

		anchor.setAttribute('id', 'graphTooltip');
		anchor.style.opacity = '0';
		pointer.setAttribute('id', 'graphTooltipPointer');
		pointer.style.backgroundColor = color;
		content.setAttribute('id', 'graphTooltipContent');
		content.style.borderColor = color;
		content.innerHTML = html;
		content.style.maxWidth = Math.min(this.contentElem.getBoundingClientRect().width - pixel.x - 35, 600) + 'px'; // Tooltip Offset [23px] + Tooltip Border [2 * 2px] + Right Page Margin [8px] = 35px
		shadow.setAttribute('id', 'graphTooltipShadow');
		anchor.appendChild(shadow);
		anchor.appendChild(pointer);
		anchor.appendChild(content);
		anchor.style.left = pixel.x + 'px';
		anchor.style.top = pixel.y + 'px';
		this.contentElem.appendChild(anchor);
		this.tooltipElem = anchor;

		let tooltipRect = content.getBoundingClientRect();
		let relativeOffset = -tooltipRect.height / 2; // Center the tooltip vertically on the vertex
		if (vertexScreenY + relativeOffset + tooltipRect.height > this.viewElem.clientHeight - 4) {
			// Not enough height below the vertex to fit the vertex, shift it up.
			relativeOffset = (this.viewElem.clientHeight - vertexScreenY - 4) - tooltipRect.height;
		}
		if (vertexScreenY + relativeOffset < 4) {
			// Not enough height above the vertex to fit the tooltip, shift it down.
			relativeOffset = -vertexScreenY + 4;
		}
		pointer.style.top = (-relativeOffset) + 'px';
		anchor.style.top = (pixel.y + relativeOffset) + 'px';
		shadow.style.width = tooltipRect.width + 'px';
		shadow.style.height = tooltipRect.height + 'px';
		anchor.style.opacity = '1';
	}

	private closeTooltip() {
		if (this.tooltipId > -1) {
			const commitElem = findCommitElemWithId(getCommitElems(), this.tooltipId);
			if (commitElem !== null) commitElem.classList.remove(CLASS_GRAPH_VERTEX_ACTIVE);
			this.tooltipId = -1;
		}

		if (this.tooltipElem !== null) {
			this.tooltipElem.remove();
			this.tooltipElem = null;
		}

		if (this.tooltipTimeout !== null) {
			clearTimeout(this.tooltipTimeout);
			this.tooltipTimeout = null;
		}

		if (this.tooltipVertex !== null) {
			this.tooltipVertex.setAttribute('r', this.tooltipVertex.classList.contains('stashOuter') ? '4.5' : '4');
			this.tooltipVertex = null;
		}
	}
}
