import {ChubExtension} from "./ChubExtension.tsx";
import {useEffect, useState} from "react";
import {DEFAULT_INITIAL, DEFAULT_MESSAGE, Extension, ExtensionResponse, InitialData} from "@chub-ai/stages-ts";

import InitData from './assets/test-init.json';

export interface TestExtensionRunnerProps<ExtensionType extends Extension<InitStateType, ChatStateType, MessageStateType, ConfigType>, InitStateType, ChatStateType, MessageStateType, ConfigType> {
    factory: (data: InitialData<InitStateType, ChatStateType, MessageStateType, ConfigType>) => ExtensionType;
}

export const TestExtensionRunner = <ExtensionType extends Extension<InitStateType, ChatStateType, MessageStateType, ConfigType>,
    InitStateType, ChatStateType, MessageStateType, ConfigType>({ factory }: TestExtensionRunnerProps<ExtensionType, InitStateType, ChatStateType, MessageStateType, ConfigType>) => {

    const [extension, _setExtension] = useState(new ChubExtension({...DEFAULT_INITIAL, ...InitData}));
    const [node, setNode] = useState(new Date());

    function refresh() {
        setNode(new Date());
    }

    async function delayedTest(test: any, delaySeconds: number) {
        await new Promise(f => setTimeout(f, delaySeconds * 1000));
        return test();
    }

    async function runTests() {
        const directions = ['up', 'down', 'right', 'left', ''];
        let tries = 45;
        while(!extension.won() && tries > 0) {
            await new Promise(f => setTimeout(f, 900));
            const randomIndex = Math.floor(Math.random() * directions.length);
            const res = await extension.beforePrompt({...DEFAULT_MESSAGE, content: directions[randomIndex]});
            if (res.extensionMessage) console.info(res.extensionMessage);
            setNode(new Date());
            tries -= 1;
        }
        if(!extension.won()) {
            await extension.beforePrompt({...DEFAULT_MESSAGE, content: 'quit'}).then(() => setNode(new Date()));
        }
    }

    useEffect(() => {
        extension.load().then((res) => {
            console.info(`Test Extension Runner load success result was ${res.success}`);
            if(!res.success || res.error != null) {
                console.error(`Error from extension during load, error: ${res.error}`);
            } else {
                runTests().then(() => console.info("Done running tests."));
            }
        });
    }, []);

    return <>
        <div style={{display: 'none'}}>{String(node)}{window.location.href}</div>
        {extension == null ? <div>Extension loading...</div> : extension.render()}
    </>
}