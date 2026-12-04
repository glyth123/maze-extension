import {ReactElement} from "react";
import {AspectRatio, Extension, ExtensionResponse, InitialData, Message} from "@chub-ai/stages-ts";
import {LoadResponse} from "@chub-ai/stages-ts/dist/types/load";
import SquareMaze, {generateMaze} from "./SquareMaze.tsx";
import {deserializeVisited} from "./solver.ts";
import {canMove, deserializeMazeCell, MazeGrid, MazeWall} from "./maze.ts";

type MessageStateType = {userLocation: { posX: number, posY: number, facingX: number, facingY: number }, image: string};

type ConfigType = { size?: number | null, imagePromptPrefix?: string | null, startDistance?: number | null };

type ChatStateType = {
    visited: {[key: number]: Set<number>}
    stalker: {posX: number, posY: number} | null
    captured: boolean
    capturedTurns: number
    stalkerSeen: boolean
}

type InitStateType = {
    maze: MazeGrid
};

const STALKER_LINES = {
    first: ["you are being stalked."],
    far: [
        "something is behind you.",
        "there is something in the shadows, watching.",
        "the corridor behind you is not empty.",
        "footsteps, keeping time with yours.",
        "a tall female stands at the far end of the path, and she is watching you.",
        "she is there again, further back than before, and she is watching.",
        "you look back and the hedge is a hedge, and then it isn't.",
    ],
    mid: [
        "a tall female stares at you from several meters behind.",
        "she has not stopped walking since you last looked.",
        "you catch her between the gaps in the hedges, keeping pace.",
        "the sound behind you is closer now, and steady.",
    ],
    close: [
        "she is almost at your back.",
        "you can hear her breathing over your own.",
        "if you turned now you would already be inside her reach.",
        "the hedge between you hides nothing.",
    ],
    onYou: ["she has you.", "her hand closes around you.", "there is nowhere left to step."],
    rare: [
        "there's another tall female in the shadows... wait. is that the same girl?",
        "you pass a gap and she is ahead of you, and then behind you. the same girl. surely.",
        "for a moment there are two of her, one at each end of the corridor, and then only one.",
        "she was in front of you a second ago. she is behind you now.",
    ],
};

export class ChubExtension extends Extension<InitStateType, ChatStateType, MessageStateType, ConfigType> {
    userLocation: { posX: number, posY: number, facingX: number, facingY: number };
    maze: MazeGrid
    mazeId: string
    size: number
    imagePromptPrefix: string
    image: string
    visited: {[key: number]: Set<number>}
    stalker: {posX: number, posY: number} | null
    captured: boolean
    capturedTurns: number
    stalkerSeen: boolean
    lastLine: string | null
    startDistance: number
    quit: boolean

    constructor(data: InitialData<InitStateType, ChatStateType, MessageStateType, ConfigType>) {
        super(data);
        const {characters, config, messageState, chatState, initState} = data;
        this.quit = false;
        this.lastLine = null;
        this.stalkerSeen = false;
        this.size = 20;
        if(initState != null && initState.hasOwnProperty('maze') && initState.maze != null) {
            this.maze = initState.maze
            this.size = this.maze.length;
            this.maze.forEach(row => {
                row.forEach(col => {
                    col.walls = deserializeMazeCell(col).walls;
                })
            })
        } else {
            this.maze = generateMaze(this.size, this.size);
        }
        if(config != null && config.imagePromptPrefix != null && config.imagePromptPrefix.trim() !== '') {
            this.imagePromptPrefix = config.imagePromptPrefix;
        } else {
            this.imagePromptPrefix = 'Highest quality, 8K, digital art, ';
        }
        this.startDistance = 3;
        this.startDistance = Math.min(this.startDistance, this.size - 2);
        const charIds = Object.keys(characters);
        this.mazeId = charIds.filter(charId => !characters[charId].isRemoved)[0] ?? charIds[0];
        if(messageState != null) {
            this.userLocation = messageState.userLocation;
            this.image = messageState.image;
        } else {
            const middle = Math.floor(this.size / 2);
            this.userLocation = {posX: middle, posY: middle, facingX: 0, facingY: 1};
            this.image = '';
        }
        this.visited = chatState != null ? deserializeVisited(chatState.visited) : {};
        this.stalker = chatState != null && chatState.stalker != null ? chatState.stalker : null;
        this.captured = chatState != null && chatState.captured === true;
        this.capturedTurns = chatState != null && typeof chatState.capturedTurns === 'number' ? chatState.capturedTurns : 0;
        this.stalkerSeen = chatState != null && chatState.stalkerSeen === true;
        if (this.stalker == null) this.placeStalker();
        this.visit();
    }

    pickLine(band: keyof typeof STALKER_LINES): string {
        const pool = STALKER_LINES[band];
        const fresh = pool.filter(l => l !== this.lastLine);
        const source = fresh.length ? fresh : pool;
        const pick = source[Math.floor(Math.random() * source.length)];
        this.lastLine = pick;
        return pick;
    }

    lineForDistance(d: number): string {
        const rare = Math.random() < 0.2;
        if (d <= 1) return this.pickLine('close');
        if (d <= 3) return rare ? this.pickLine('rare') : this.pickLine('mid');
        return rare ? this.pickLine('rare') : this.pickLine('far');
    }

    neighbours(x: number, y: number): [number, number][] {
        const c = this.maze[x][y];
        const out: [number, number][] = [];
        if (!c.walls[MazeWall.up] && x > 0) out.push([x - 1, y]);
        if (!c.walls[MazeWall.down] && x < this.size - 1) out.push([x + 1, y]);
        if (!c.walls[MazeWall.left] && y > 0) out.push([x, y - 1]);
        if (!c.walls[MazeWall.right] && y < this.size - 1) out.push([x, y + 1]);
        return out;
    }

    bfs(x0: number, y0: number): number[][] {
        const d: number[][] = this.maze.map(row => row.map(() => -1));
        d[x0][y0] = 0;
        const q: [number, number][] = [[x0, y0]];
        while (q.length) {
            const [x, y] = q.shift()!;
            for (const [nx, ny] of this.neighbours(x, y)) {
                if (d[nx][ny] < 0) {
                    d[nx][ny] = d[x][y] + 1;
                    q.push([nx, ny]);
                }
            }
        }
        return d;
    }

    distanceTo(from: {posX: number, posY: number}) {
        return this.bfs(from.posX, from.posY)[this.userLocation.posX][this.userLocation.posY];
    }

    stepToward(from: {posX: number, posY: number}) {
        const d = this.bfs(from.posX, from.posY);
        const here = d[this.userLocation.posX][this.userLocation.posY];
        if (here <= 0) return {...from};
        for (const [nx, ny] of this.neighbours(from.posX, from.posY)) {
            if (d[nx][ny] === here - 1) return {posX: nx, posY: ny};
        }
        return {...from};
    }

    placeStalker() {
        const d = this.bfs(this.userLocation.posX, this.userLocation.posY);
        const candidates: {posX: number, posY: number}[] = [];
        let furthest: {posX: number, posY: number} | null = null;
        let max = 0;
        for (let x = 0; x < this.size; x++) {
            for (let y = 0; y < this.size; y++) {
                if (d[x][y] === this.startDistance) candidates.push({posX: x, posY: y});
                if (d[x][y] > max) { max = d[x][y]; furthest = {posX: x, posY: y}; }
            }
        }
        const pool = candidates.length ? candidates : (furthest ? [furthest] : []);
        this.stalker = pool.length ? {...pool[Math.floor(Math.random() * pool.length)]} : {...this.userLocation};
        this.stalkerSeen = false;
    }

    reset() {
        this.visited = {};
        const middle = Math.floor(this.size / 2);
        this.userLocation = {posX: middle, posY: middle, facingX: 0, facingY: 1};
        this.image = '';
        this.quit = false;
        this.captured = false;
        this.capturedTurns = 0;
        this.lastLine = null;
        this.placeStalker();
        this.visit();
    }

    serializeVisited() {
        const out: {[key: number]: number[]} = {};
        for (const k in this.visited) out[k] = Array.from(this.visited[k]);
        return out;
    }

    async load(): Promise<Partial<LoadResponse<InitStateType, ChatStateType, MessageStateType>>> {
        return {
            success: true,
            error: null,
            initState: { maze: this.maze },
            messageState: {userLocation: {...this.userLocation}, image: this.image},
            chatState: {visited: this.serializeVisited() as any, stalker: this.stalker, captured: this.captured, capturedTurns: this.capturedTurns, stalkerSeen: this.stalkerSeen},
        };
    }

    async setState(state: MessageStateType): Promise<void> {
        if (state != null) {
            this.userLocation = {...this.userLocation, ...state.userLocation};
            this.image = state.image;
        }
    }

    async beforePrompt(userMessage: Message): Promise<Partial<ExtensionResponse<ChatStateType, MessageStateType>>> {
        const {content} = userMessage;
        const lowerString = content.toLowerCase();
        let moved = false;
        let steps = 0;

        const dirRe = /\b(up|down|left|right)\b(?:\s*[,x*]?\s*(\d{1,2}))?/g;
        let m: RegExpExecArray | null;
        while ((m = dirRe.exec(lowerString)) != null) {
            const wall = m[1] as MazeWall;
            const count = m[2] != null ? Math.min(parseInt(m[2], 10), 40) : null;
            let taken = 0;
            while (canMove(wall, this.maze[this.userLocation.posX][this.userLocation.posY], count != null ? false : moved, this.userLocation, this.size)) {
                switch (wall) {
                    case MazeWall.right:
                        this.userLocation.posY += 1;
                        break;
                    case MazeWall.left:
                        this.userLocation.posY -= 1;
                        break;
                    case MazeWall.up:
                        this.userLocation.posX -= 1;
                        break;
                    case MazeWall.down:
                        this.userLocation.posX += 1;
                        break;
                    default:
                        break;
                }
                moved = true;
                steps++;
                taken++;
                this.visit();
                if (count != null && taken >= count) break;
            }
        }

        const waited = /\bwait\b/.test(lowerString);
        const didReset = /\breset\b/.test(lowerString);

        if (didReset) {
            this.reset();
        } else if (/\bquit\b/.test(lowerString)) {
            this.quit = true;
        } else if (/\bretry\b/.test(lowerString)) {
            this.quit = false;
        }

        let caught = false;
        let dist = this.startDistance;

        if (!this.won() && !this.quit) {
            if (this.captured) {
                if (moved) {
                    if (this.capturedTurns >= 2) {
                        this.captured = false;
                        this.capturedTurns = 0;
                        this.placeStalker();
                    } else {
                        this.stalker = {...this.userLocation};
                    }
                } else if (waited) {
                    this.capturedTurns++;
                    this.stalker = {...this.userLocation};
                }
            } else if (this.stalker != null && !didReset) {
                const n = Math.max(1, steps);
                for (let i = 0; i < n; i++) {
                    this.stalker = this.stepToward(this.stalker);
                }
                if (this.distanceTo(this.stalker) <= 0) {
                    caught = true;
                    this.captured = true;
                    this.capturedTurns = 0;
                }
            }
            if (this.stalker != null) dist = this.distanceTo(this.stalker);
        }

        let modifiedMessage = null;
        let extensionMessage = null;
        if(this.won()) {
            extensionMessage = "-- Important System Note: the player(s) have reached the exit of The Maze! Game Won! --";
        } else if (this.quit) {
            extensionMessage = "-- Important System Note: the player(s) have given up and quit. The way out is now revealed to them, but they have lost forever. --";
        } else if (caught) {
            extensionMessage = `-- Important System Note: ${this.pickLine('onYou')} The stalker has reached {{user}} in this tile and takes hold of them. Write the encounter here: slow, silent, inevitable, and explicit. She does not speak. She does not dissolve. End on her still holding {{user}}, and leave the maze open behind her. --`;
        } else if (!this.stalkerSeen) {
            this.stalkerSeen = true;
            extensionMessage = `-- Important System Note: ${this.pickLine('first')} She is ${dist} paces behind {{user}} in the corridor. Describe her at the edge of sight. She does not speak and does not dissolve. --`;
        } else if (this.captured) {
            extensionMessage = `-- Important System Note: she still has hold of {{user}} and is walking them through the hedge with her. Continue the encounter. She does not speak. --`;
        } else {
            extensionMessage = `-- Important System Note: ${this.lineForDistance(dist)} --`;
        }
        return {
            extensionMessage,
            messageState: {userLocation: {...this.userLocation}, image: this.image},
            chatState: {visited: this.serializeVisited() as any, stalker: this.stalker, captured: this.captured, capturedTurns: this.capturedTurns, stalkerSeen: this.stalkerSeen},
            modifiedMessage,
            error: null
        };
    }

    won() {
        return this.userLocation.posX == 0 || this.userLocation.posY == 0 || this.userLocation.posY == this.size - 1 || this.userLocation.posX == this.size - 1;
    }

    async afterResponse(botMessage: Message): Promise<Partial<ExtensionResponse<ChatStateType, MessageStateType>>> {
        const {content, anonymizedId} = botMessage;
        let modifiedMessage = null;
        let systemMessage = "";
        if(anonymizedId == this.mazeId) {
            if(content.includes('```')) {
                modifiedMessage = content.substring(0, content.indexOf('```'));
            }
            if (!this.won() && !this.quit) {
                let prompt = '';
                if (modifiedMessage != null) {
                    prompt += modifiedMessage;
                } else {
                    prompt += content;
                }
                const open = content.lastIndexOf('<');
                const close = content.lastIndexOf('>');
                if(open >= 0 && close > open && close - open < 400) {
                    modifiedMessage = modifiedMessage != null ? modifiedMessage.substring(0, close+1) : content.substring(0, close+1);
                    prompt = content.substring(open + 1, close);
                } else {
                    prompt = prompt.substring(0, 400);
                }
                this.generator.makeImage({aspect_ratio: AspectRatio.SQUARE,
                    negative_prompt: "", prompt: this.imagePromptPrefix + prompt,
                    seed: 0}).then(image => {
                    if (image != null && image.url != null) {
                        this.image = image.url;
                    }
                }).catch(() => {});
            }
            const atEdge = this.userLocation.posX == 0 || this.userLocation.posY == 0 || this.userLocation.posX >= this.maze.length - 1 || this.userLocation.posY >= this.maze[0].length - 1;
            if (atEdge || this.quit) {
                systemMessage = "```\n" + (atEdge ? "Maze Complete." : "You gave up.") + "\n[ reset ]\n```";
            } else {
                let avail = [];
                systemMessage = "```\nAvailable Directions:\n";
                const current = this.maze[this.userLocation.posX][this.userLocation.posY];
                if(!current.walls[MazeWall.up]) {
                    avail.push('up');
                }
                if(!current.walls[MazeWall.down]) {
                    avail.push('down');
                }
                if(!current.walls[MazeWall.left]) {
                    avail.push('left');
                }
                if(!current.walls[MazeWall.right]) {
                    avail.push('right');
                }
                avail.push('wait');
                avail.push('quit');
                systemMessage += `[ ${avail.join(', ')} ]`;
                if (!this.captured && this.stalker != null) {
                    systemMessage += ` · ${this.distanceTo(this.stalker)} paces`;
                }
                systemMessage += "\n```";
            }
            if (!this.won() && !this.quit && this.stalker != null) {
                systemMessage += this.captured
                    ? "\n\n*she has you.*"
                    : `\n\n*${this.lineForDistance(this.distanceTo(this.stalker))}*`;
            }
        }
        return {
            extensionMessage: null,
            messageState: {userLocation: {...this.userLocation}, image: this.image},
            chatState: {visited: this.serializeVisited() as any, stalker: this.stalker, captured: this.captured, capturedTurns: this.capturedTurns, stalkerSeen: this.stalkerSeen},
            modifiedMessage,
            systemMessage,
            error: null
        };
    }

    visit() {
        for (let r = -1; r < 2; r++) {
            for (let c = -1; c < 2; c++) {
                if (this.userLocation.posX + r < 0 || this.userLocation.posY + c < 0 || this.userLocation.posX + r >= this.maze.length || this.userLocation.posY + c >= this.maze[0].length) {
                    continue;
                }
                this.maze[this.userLocation.posX + r][this.userLocation.posY + c].visited = true;
                if (!this.visited[this.userLocation.posX + r]) {
                    this.visited[this.userLocation.posX + r] = new Set();
                }
                this.visited[this.userLocation.posX + r].add(this.userLocation.posY + c);
            }
        }
    }

    render(): ReactElement {
        return <>
            <SquareMaze grid={this.maze} userLocation={this.userLocation} quit={this.quit || this.won()} stalker={this.stalker} />
            {this.image != null && this.image != '' && <img src={this.image} />}
        </>
    }
}
