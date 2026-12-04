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
    trail: {posX: number, posY: number}[]
    stalker: {posX: number, posY: number} | null
    captured: boolean
}

type InitStateType = {
    maze: MazeGrid
};

const STALKER_LINES = {
    first: [
        "you are being stalked.",
    ],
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
    onYou: [
        "she has you.",
        "her hand closes around you.",
        "there is nowhere left to step.",
    ],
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
    trail: {posX: number, posY: number}[]
    stalker: {posX: number, posY: number} | null
    captured: boolean
    stalkerSeen: boolean
    lastLine: string | null
    startDistance: number
    quit: boolean

    constructor(data: InitialData<InitStateType, ChatStateType, MessageStateType, ConfigType>) {
        super(data);
        const {
            characters,
            users,
            config,
            messageState,
            chatState,
            initState
        } = data;
        this.quit = false;
        this.lastLine = null;
        this.stalkerSeen = false;
        this.size = config != null && config.hasOwnProperty('size') && config.size != null ? config.size : 20;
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
        if(config != null && config.hasOwnProperty('imagePromptPrefix') && config.imagePromptPrefix != null) {
            this.imagePromptPrefix = config.imagePromptPrefix;
        } else {
            this.imagePromptPrefix = 'Highest quality, 8K, digital art, ';
        }
        this.startDistance = config != null && config.hasOwnProperty('startDistance') && config.startDistance != null
            ? config.startDistance
            : 8;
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
        this.trail = chatState != null && chatState.trail != null ? chatState.trail : [];
        this.stalker = chatState != null && chatState.stalker != null ? chatState.stalker : null;
        this.captured = chatState != null && chatState.captured === true;
        if (this.trail.length === 0) {
            this.trail = [{posX: this.userLocation.posX, posY: this.userLocation.posY}];
        }
        if (this.stalker == null) {
            this.placeStalker();
        }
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

    placeStalker() {
        const here = {posX: this.userLocation.posX, posY: this.userLocation.posY};
        this.trail = Array.from({length: this.startDistance + 1}, () => ({...here}));
        this.stalker = {...here};
        this.stalkerSeen = false;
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
            chatState: {visited: this.serializeVisited() as any, trail: this.trail, stalker: this.stalker, captured: this.captured},
        };
    }

    async setState(state: MessageStateType): Promise<void> {
        if (state != null) {
            this.userLocation = {...this.userLocation, ...state.userLocation};
            this.image = state.image;
        }
    }

    async beforePrompt(userMessage: Message): Promise<Partial<ExtensionResponse<ChatStateType, MessageStateType>>> {
        const {
            content,
            anonymizedId,
            isBot,
            promptForId
        } = userMessage;
        let moved = false;
        const lowerString = content.toLowerCase();
        Object.values(MazeWall).forEach(wall => {
            if(lowerString.includes(wall)) {
                const wallEnum = MazeWall[wall as keyof typeof MazeWall];
                while(canMove(wallEnum, this.maze[this.userLocation.posX][this.userLocation.posY], moved, this.userLocation, this.size)) {
                    switch (wallEnum) {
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
                    this.visit();
                }
            }
        });
        if (lowerString.includes('quit')) {
            this.quit = true;
        } else if (lowerString.includes('retry')) {
            this.quit = false;
        }

        if (moved) {
            const back = this.trail.findIndex(p => p.posX === this.userLocation.posX && p.posY === this.userLocation.posY);
            if (back >= 0) {
                this.trail.length = back + 1;
            } else {
                this.trail.push({posX: this.userLocation.posX, posY: this.userLocation.posY});
                if (this.trail.length > 400) this.trail.shift();
            }
        }

        let caught = false;
        let stalkerDist = 0;

        if (!this.won() && !this.quit) {
            if (moved && this.captured) {
                this.captured = false;
                this.placeStalker();
            }

            if (this.stalker == null) {
                this.placeStalker();
            } else {
                let idx = this.trail.findIndex(p => p.posX === this.stalker!.posX && p.posY === this.stalker!.posY);
                if (idx < 0) {
                    idx = Math.max(0, this.trail.length - 1 - this.startDistance);
                    this.stalker = {...this.trail[idx]};
                }
                stalkerDist = this.trail.length - 1 - idx;

                if (!this.captured) {
                    if (stalkerDist > 0) {
                        this.stalker = {...this.trail[idx + 1]};
                        stalkerDist -= 1;
                    }
                    if (stalkerDist <= 0) {
                        caught = true;
                        this.captured = true;
                        this.stalker = {...this.userLocation};
                    }
                }
            }
        }

        let modifiedMessage = null;
        let extensionMessage = null;
        if(this.won()) {
            extensionMessage = "-- Important System Note: the player(s) have reached the exit of The Maze! Game Won! --";
        } else if (this.quit) {
            extensionMessage = "-- Important System Note: the player(s) have given up and quit. The way out is now revealed to them, but they have lost forever. --";
        } else if (caught) {
            extensionMessage = `-- Important System Note: ${this.pickLine('onYou')} The stalker has reached {{user}} in this tile and takes hold of them. Write the encounter here: slow, silent, inevitable, and explicit. She does not speak. She does not dissolve. End on her still holding {{user}}, and leave the maze open behind her. --`;
        } else if (this.stalker != null && !this.stalkerSeen) {
            this.stalkerSeen = true;
            extensionMessage = `-- Important System Note: ${this.pickLine('first')} A tall female is ${stalkerDist} paces behind {{user}} in the corridor. Describe her at the edge of sight. She does not speak and does not dissolve. --`;
        } else if (this.stalker != null) {
            extensionMessage = `-- Important System Note: ${this.lineForDistance(stalkerDist)} She is ${stalkerDist} paces behind. --`;
        }
        return {
            extensionMessage,
            messageState: {userLocation: {...this.userLocation}, image: this.image},
            chatState: {visited: this.serializeVisited() as any, trail: this.trail, stalker: this.stalker, captured: this.captured},
            modifiedMessage,
            error: null
        };
    }

    won() {
        return this.userLocation.posX == 0 || this.userLocation.posY == 0 || this.userLocation.posY == this.size - 1 || this.userLocation.posX == this.size - 1;
    }

    async afterResponse(botMessage: Message): Promise<Partial<ExtensionResponse<ChatStateType, MessageStateType>>> {
        const {
            content,
            anonymizedId,
            isBot
        } = botMessage;
        let modifiedMessage = null;
        let systemMessage = "";
        if(anonymizedId == this.mazeId) {
            if(content.includes('```')) {
                modifiedMessage = content.substring(0, content.indexOf('```'));
            }
            let prompt = this.imagePromptPrefix;
            if (modifiedMessage != null) {
                prompt += modifiedMessage
            } else {
                prompt += content;
            }
            if(content.includes('<')) {
                let end = content.length;
                if(content.includes('>')) {
                    end = content.indexOf('>');
                    modifiedMessage = modifiedMessage != null ? modifiedMessage.substring(0, end+1) : content.substring(0, end + 1);
                }
                prompt = content.substring(content.indexOf('<') + 1, end);
            }
            this.generator.makeImage({aspect_ratio: AspectRatio.SQUARE,
                negative_prompt: "", prompt: this.imagePromptPrefix + prompt,
                seed: 0}).then(image => {
                this.image = image != null ? image.url : '';
            });
            let avail = [];
            if(this.userLocation.posX == 0 || this.userLocation.posY == 0 || this.userLocation.posX >= this.maze.length - 1 || this.userLocation.posY >= this.maze[0].length - 1) {
                systemMessage = "```\nMaze Complete.\n```"
            } else {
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
                if(!this.quit) {
                    avail.push('quit');
                } else {
                    avail.push('retry');
                }
                systemMessage += `[ ${avail.join(', ')} ]`;
                systemMessage += "\n```";
            }
            if (this.stalker != null) {
                const idx = this.trail.findIndex(p => p.posX === this.stalker!.posX && p.posY === this.stalker!.posY);
                const dist = idx >= 0 ? this.trail.length - 1 - idx : 0;
                systemMessage += this.captured
                    ? "\n\n*she has you.*"
                    : `\n\n*${this.lineForDistance(dist)}* · ${dist} paces`;
            }
        }
        return {
            extensionMessage: null,
            messageState: {userLocation: {...this.userLocation}, image: this.image},
            chatState: {visited: this.serializeVisited() as any, trail: this.trail, stalker: this.stalker, captured: this.captured},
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
