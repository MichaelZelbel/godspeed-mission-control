// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {readFileSync} from 'node:fs';
import {useState} from 'react';
import {join} from 'node:path';
import '@testing-library/jest-dom/vitest';
import ChatComposer from './ChatComposer';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import {ChatConnectionEmptyState} from './ChatConnectionEmptyState';
import {loadChatOptions} from '@/local/chat-options.mjs';
import { WAIT } from "@/test/wait-limits";

// Issue #563: with no AI connected the model picker said "Connected model" while the Dashboard and
// the chat said no AI is connected. The same composer is the global chat's, a note's and a collection's.
const answer=(body:object)=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}})));
function show(){
 const props={value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'',effort:'',onModel:vi.fn(),onEffort(){},reply:'',onError(){}};
 render(<ChatComposer {...props}/>);return props;
}
// jsdom has no AbortSignal.timeout or AbortSignal.any, which the model loader uses in browsers; these stand-ins never fire.
beforeEach(()=>{const S=AbortSignal as any;S.timeout??=()=>new AbortController().signal;S.any??=(signals:AbortSignal[])=>signals[0];});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.useRealTimers();});

it('does not let an older options response overwrite a newer live state',async()=>{
 let finishOlder:(value:Response)=>void=()=>{};
 const older=loadChatOptions({fetcher:()=>new Promise(resolve=>{finishOlder=resolve;})});
 const refused=await loadChatOptions({fetcher:async()=>new Response(JSON.stringify({connected:true,usable:false,availability:'refused',current:'fictional-model',models:[{id:'fictional-model',efforts:[]}]}),{headers:{'Content-Type':'application/json'}})});
 finishOlder(new Response(JSON.stringify({connected:true,usable:true,availability:'ready',current:'fictional-model',models:[{id:'fictional-model',efforts:[]}]}),{headers:{'Content-Type':'application/json'}}));
 expect(await older).toEqual(refused);
});

it('refreshes an already-open composer when an AI is connected',async()=>{
 vi.useFakeTimers();let connected=false;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(connected?{connected:true,usable:true,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}:{connected:false,usable:false,current:'No AI connected',models:[{id:'',efforts:[]}]}),{headers:{'Content-Type':'application/json'}})));
 const props=show();await vi.waitFor(()=>expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('No AI connected'), WAIT);
 connected=true;await act(()=>vi.advanceTimersByTimeAsync(5000));
 expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model');expect(props.onModel).not.toHaveBeenCalledWith('fictional-model');
});

it('keeps an open chat notice and picker on the same state after reconnection',async()=>{
 vi.useFakeTimers();let ready=false;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(ready?{connected:true,usable:true,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}:{connected:true,usable:false,availability:'refused',current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}),{headers:{'Content-Type':'application/json'}})));
 const props={value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'',effort:'',onModel:vi.fn(),onEffort(){},reply:'',onError(){}};
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><ChatConnectionEmptyState ready={<p>Ready notice</p>}/><ChatComposer {...props}/></MemoryRouter></QueryClientProvider>);
 await vi.waitFor(()=>expect(screen.getByText('Your AI key or sign-in was refused')).toBeInTheDocument(), WAIT);
 expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model');
 ready=true;await act(()=>vi.advanceTimersByTimeAsync(5000));
 await vi.waitFor(()=>expect(screen.getByText('Ready notice')).toBeInTheDocument(), WAIT);
 expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model');
});

it('an open chat notice and its picker follow a refusal, an outage and recovery within about five seconds, without a reload',async()=>{
 vi.useFakeTimers();let state:'ready'|'refused'|'unreachable'='ready';
 const body=()=>state==='ready'?{connected:true,usable:true,availability:'ready',current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}:{connected:true,usable:false,availability:state,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]};
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(body()),{headers:{'Content-Type':'application/json'}})));
 const props={value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'',effort:'',onModel:vi.fn(),onEffort(){},reply:'',onError(){}};
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><ChatConnectionEmptyState ready={<p>Ready notice</p>}/><ChatComposer {...props}/></MemoryRouter></QueryClientProvider>);
 await vi.waitFor(()=>expect(screen.getByText('Ready notice')).toBeInTheDocument(), WAIT);
 for(const [next,notice,picker] of [['refused','Your AI key or sign-in was refused','fictional-model'],['unreachable','Your AI could not be reached','fictional-model'],['ready','Ready notice','fictional-model']] as const){
  state=next;
  // Two seconds, well inside the five the server takes between its own checks: the page reads the
  // shared state each second, and the picker refreshes as soon as that state changes.
  await act(()=>vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText(notice)).toBeInTheDocument();
  expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue(picker);
 }
});

// #1124: a model list that cannot load is asked again after 5 s, 15 s, 60 s, by the one shared read, with
// the app's own client settings (retry once) and a composer open beside the notice.
it('asks a failing model list at most four times in 30 seconds with a chat open, says why, and recovers',async()=>{
 vi.useFakeTimers();let failing=true,asked=0;
 vi.stubGlobal('fetch',vi.fn(async()=>{asked++;return failing?new Response(JSON.stringify({error:'Model choices could not be loaded'}),{status:500,headers:{'Content-Type':'application/json'}}):new Response(JSON.stringify({connected:true,usable:true,current:'fictional-model',models:[{id:'fictional-model',efforts:[]}]}),{headers:{'Content-Type':'application/json'}});}));
 const props={value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'',effort:'',onModel:vi.fn(),onEffort(){},reply:'',onError(){}};
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:1,refetchOnWindowFocus:true}}})}><MemoryRouter><ChatConnectionEmptyState ready={<p>Ready notice</p>}/><ChatComposer {...props}/></MemoryRouter></QueryClientProvider>);
 await act(()=>vi.advanceTimersByTimeAsync(30000));
 expect(screen.getByText('The list of AI models could not be loaded.')).toBeInTheDocument();
 expect(asked).toBeLessThanOrEqual(4);
 failing=false;await act(()=>vi.advanceTimersByTimeAsync(60000));
 expect(screen.getByText('Ready notice')).toBeInTheDocument();
 expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model');
});

it('with no AI connected the model picker says so and both pickers are off',async()=>{
 answer({connected:false,usable:false,current:'No AI connected',models:[{id:'',efforts:[]}]});show();
 const model=screen.getByRole('combobox',{name:'Model'});
 await waitFor(()=>expect(model).toHaveDisplayValue('No AI connected'), WAIT);
 expect(model).toBeDisabled();expect(screen.getByRole('combobox',{name:'Reasoning effort'})).toBeDisabled();
 expect(screen.queryByText('Connected model')).not.toBeInTheDocument();
});

it('labels the disabled picker when the saved AI connection is unreadable',async()=>{
 answer({connected:true,usable:false,availability:'unreadable',current:'',models:[{id:'',efforts:[]}]});show();
 const model=screen.getByRole('combobox',{name:'Model'});
 await waitFor(()=>expect(model).toHaveDisplayValue('Connection unreadable'), WAIT);
 expect(model).toHaveAttribute('title','Connection unreadable');
 expect(model).toBeDisabled();
 expect(screen.queryByText('Connected model')).not.toBeInTheDocument();
});

it('a connected AI without a model list still shows the connected model',async()=>{
 answer({current:'Connected model',models:[{id:'',efforts:[]}]});show();
 const model=screen.getByRole('combobox',{name:'Model'});
 await waitFor(()=>expect(model).toHaveDisplayValue('Connected model'), WAIT);
 expect(model).toBeEnabled();
});

it('a connected AI keeps its model and effort choices',async()=>{
 answer({current:'fictional-model',models:[{id:'fictional-model',efforts:['low','high']},{id:'other-model',efforts:[]}]});
 const props=show();
 await waitFor(()=>expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model'), WAIT);
 expect(screen.getByRole('option',{name:'fictional-model'})).toBeInTheDocument();expect(screen.getByRole('option',{name:'other-model'})).toBeInTheDocument();
 expect(screen.getByRole('combobox',{name:'Model'})).toBeEnabled();
});

// #1696: every message named the connected model as if the person had picked it, which a fresh server
// could not answer, and the reading every five seconds put a model they did pick back to the connected one.
it('names no model while the person picked none, and keeps their pick through later readings',async()=>{
 vi.useFakeTimers();
 answer({current:'fictional-model',models:[{id:'fictional-model',efforts:['low']},{id:'other-model',efforts:['high']}]});
 let sent={model:'',effort:''};
 function Chat(){
  const [model,setModel]=useState(''),[effort,setEffort]=useState('');sent={model,effort};
  return <ChatComposer value="Hello" onChange={()=>{}} onSend={()=>{}} onStop={()=>{}} busy={false} files={[]} onFiles={()=>{}} model={model} effort={effort} onModel={setModel} onEffort={setEffort} reply="" onError={()=>{}}/>;
 }
 render(<Chat/>);
 const model=screen.getByRole('combobox',{name:'Model'}),effort=screen.getByRole('combobox',{name:'Reasoning effort'});
 await vi.waitFor(()=>expect(model).toHaveDisplayValue('fictional-model'), WAIT);
 await act(()=>vi.advanceTimersByTimeAsync(11000));
 expect(sent).toEqual({model:'',effort:''});
 fireEvent.change(model,{target:{value:'other-model'}});fireEvent.change(effort,{target:{value:'high'}});
 await act(()=>vi.advanceTimersByTimeAsync(11000));
 expect(model).toHaveDisplayValue('other-model');expect(sent).toEqual({model:'other-model',effort:'high'});
 // Back to the connected one is no pick again.
 fireEvent.change(model,{target:{value:'fictional-model'}});expect(sent).toEqual({model:'',effort:''});
 // A pick the connected AI no longer offers is dropped, its effort too.
 fireEvent.change(model,{target:{value:'other-model'}});fireEvent.change(effort,{target:{value:'high'}});
 answer({current:'new-model',models:[{id:'new-model',efforts:['low']}]});
 await act(()=>vi.advanceTimersByTimeAsync(6000));
 expect(model).toHaveDisplayValue('new-model');expect(sent).toEqual({model:'',effort:''});
});

it('clears an already selected model when the connected AI is unusable',async()=>{
 answer({connected:true,usable:false,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]});
 const props={value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'fictional-model',effort:'high',onModel:vi.fn(),onEffort:vi.fn(),reply:'',onError(){}};
 const {rerender}=render(<ChatComposer {...props}/>);
 await waitFor(()=>expect(props.onModel).toHaveBeenCalledWith(''), WAIT);
 expect(props.onEffort).toHaveBeenCalledWith('');
 rerender(<ChatComposer {...props} model="" effort=""/>);
 expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model');
 expect(screen.getByRole('combobox',{name:'Model'})).toBeDisabled();
});

it('refreshes an already-open chat when AI availability changes',async()=>{
 vi.useFakeTimers({toFake:['setInterval','clearInterval']});let available=false;
 vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(available?{connected:true,usable:true,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}:{connected:false,current:'No AI connected',models:[{id:'',efforts:[]}]}),{headers:{'Content-Type':'application/json'}})));
 const props=show();
 await waitFor(()=>expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('No AI connected'), WAIT);
 available=true;await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
 await waitFor(()=>expect(screen.getByRole('combobox',{name:'Model'})).toHaveDisplayValue('fictional-model'), WAIT);
 expect(props.onModel).not.toHaveBeenCalledWith('fictional-model');
 expect(screen.getByRole('combobox',{name:'Model'})).toBeEnabled();
});

// #808: the pickers read "Model: Your AI could not be reached" and "Effort: Your AI could not be
// reached". They keep naming the model and effort, switched off; the notice above says the state once.
it.each([
 ['refused','Your AI key or sign-in was refused'],
 ['unreachable','Your AI could not be reached'],
 ['settings-only','Your AI is connected only to the notebook'],
] as const)('an AI marked %s keeps the model and effort names in its switched-off pickers and says its state once, outside them',async(availability,notice)=>{
 answer({connected:true,usable:false,availability,current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><ChatConnectionEmptyState ready={<p>Ready notice</p>}/><ChatComposer {...{value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:'',effort:'',onModel(){},onEffort(){},reply:'',onError(){}}}/></MemoryRouter></QueryClientProvider>);
 const model=screen.getByRole('combobox',{name:'Model'}),effort=screen.getByRole('combobox',{name:'Reasoning effort'});
 await waitFor(()=>expect(model).toHaveDisplayValue('fictional-model'), WAIT);
 expect(model).toBeDisabled();expect(effort).toBeDisabled();expect(effort).toHaveDisplayValue('Auto');
 await waitFor(()=>expect(screen.getAllByText(notice)).toHaveLength(1), WAIT);
 expect(model.closest('[data-chat-toolbar]')).not.toHaveTextContent(/Your AI|refused|could not be reached|Model:|Effort:/);
});

it.each([
 ['collection chat at 1280 px','No AI connected',{connected:false,usable:false,current:'No AI connected',models:[{id:'',efforts:[]}]}],
 ['collection chat at 1280 px','claude-sonnet-4-5-20250929',{connected:true,current:'claude-sonnet-4-5-20250929',models:[{id:'claude-sonnet-4-5-20250929',efforts:[]}]}],
 ['collection chat at 1280 px','Model choices unavailable',null],
 ['full chat at 1280 px','fictional-model',{connected:true,usable:false,availability:'unreachable',current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}],
 ['pop-out chat at 720 px','fictional-model',{connected:true,usable:false,availability:'refused',current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}],
 ['Settings-only chat at 720 px','fictional-model',{connected:true,usable:false,availability:'settings-only',current:'fictional-model',models:[{id:'fictional-model',efforts:['high']}]}],
 ['floating chat at 375 px','No AI connected',{connected:false,usable:false,current:'No AI connected',models:[{id:'',efforts:[]}]}],
 ['floating chat at 375 px','claude-sonnet-4-5-20250929',{connected:true,current:'claude-sonnet-4-5-20250929',models:[{id:'claude-sonnet-4-5-20250929',efforts:[]}]}],
 ['floating chat at 375 px','Model choices unavailable',null],
] as const)('%s leaves the complete current Model label readable in the narrow composer',async(_surface,label,state)=>{
 if(state)answer(state);else vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('offline');}));
 const width=_surface.startsWith('full')?1280:_surface.includes('375')?351:_surface.includes('720')?720:480;
 const {container}=render(<div style={{width}}><ChatComposer {...{value:'',onChange(){},onSend(){},onStop(){},busy:false,files:[],onFiles(){},model:state?.current||'',effort:'',onModel(){},onEffort(){},reply:'',onError(){}}}/></div>);
 const model=screen.getByRole('combobox',{name:'Model'});
 await waitFor(()=>expect(model).toHaveDisplayValue(label), WAIT);
 const css=readFileSync(join(process.cwd(),'src/index.css'),'utf8');
 expect(css).toMatch(/@container \(max-width: 48rem\)[\s\S]*?\[data-chat-toolbar\][\s\S]*?display: grid;[\s\S]*?grid-template-columns: 2\.75rem minmax\(0, 1fr\) auto;/);
 expect(css).toMatch(/@container \(max-width: 48rem\)[\s\S]*?\[data-chat-model\][\s\S]*?grid-column: 1 \/ -1;[\s\S]*?max-width: none;[\s\S]*?width: 100%;/);
 expect(css).toMatch(/@container \(max-width: 48rem\)[\s\S]*?\[data-chat-effort\][\s\S]*?grid-column: 1 \/ -1;[\s\S]*?max-width: none;[\s\S]*?width: 100%;/);
 expect(container.querySelector('[data-chat-toolbar]')).toContainElement(model);
});

it('keeps model selection and Enter submission behavior with the responsive toolbar',async()=>{
 answer({current:'fictional-model',models:[{id:'fictional-model',efforts:[]},{id:'other-model',efforts:[]}]});
 const onModel=vi.fn(),onSend=vi.fn();
 render(<div style={{width:351}}><ChatComposer {...{value:'Ready',onChange(){},onSend,onStop(){},busy:false,files:[],onFiles(){},model:'fictional-model',effort:'',onModel,onEffort(){},reply:'',onError(){}}}/></div>);
 const model=screen.getByRole('combobox',{name:'Model'});
 await waitFor(()=>expect(model).toBeEnabled(), WAIT);
 fireEvent.change(model,{target:{value:'other-model'}});
 expect(onModel).toHaveBeenLastCalledWith('other-model');
 fireEvent.keyDown(screen.getByRole('textbox',{name:'Message'}),{key:'Enter',shiftKey:false});
 expect(onSend).toHaveBeenCalledOnce();
});

it('keeps the composer border whole while the message box has focus: no ring offset paints over it, and the composer shows the focus ring',()=>{
  const {container}=render(<ChatComposer value="" onChange={()=>{}} onSend={()=>{}} onStop={()=>{}} busy={false} files={[]} onFiles={()=>{}} model="" effort="" onModel={()=>{}} onEffort={()=>{}} reply="" onError={()=>{}}/>);
  const box=screen.getByLabelText('Message');
  expect(box.className).toContain('focus-visible:ring-offset-0');
  expect(box.className).not.toMatch(/(^|\s)focus-visible:ring-offset-2/);
  const composer=container.querySelector('.chat-composer')!;
  expect(composer.className).toContain('border');
  expect(composer.className).toContain('focus-within:ring-2');
});
