// @vitest-environment jsdom
// 28 December 2026: a double click saved a journal entry twice, a deadline showed an hour nobody chose
// (and the wrong day east of UTC), and a failed save said so only at the top of a very long page.
import {afterEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import {PersonalControl} from './PersonalControl';
import {WAIT} from '@/test/wait-limits';

const personal={deadlines:[{id:'d1',title:'File the form',status:'open',due_at:'2026-12-30T12:00:00Z',_hash:'h'}],talks:[],journal:[],health:[],habits:[],forecasts:[],watch:[],jobs:[]};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

function setup(operationAnswer:()=>Promise<Response>){
  const posts:any[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
    const route=String(url);
    if(route==='/api/personal')return json(personal);
    if(route==='/api/domain-watches')return json({domains:[]});
    if(route==='/api/functions/personal-operation'){posts.push(JSON.parse(String(init?.body)));return operationAnswer();}
    return json({data:[]});
  }));
  render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><MemoryRouter><PersonalControl/></MemoryRouter></QueryClientProvider>);
  return posts;
}

describe('Follow-through in Settings',{timeout:30_000},()=>{
  it('shows a deadline as its calendar day, with no hour',async()=>{
    setup(async()=>json({saved:true}));
    expect(await screen.findByText(/File the form, due Dec 30, 2026$/,undefined,WAIT)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Dec 30, 2026, \d\d:\d\d/);
  });

  it('saves a journal entry once however often the button is pressed, then clears the box and says so',async()=>{
    let release:(response:Response)=>void=()=>{};
    const posts=setup(()=>new Promise<Response>(resolve=>{release=resolve;}));
    const box=await screen.findByLabelText('What happened or what are you starting?',undefined,WAIT);
    fireEvent.change(box,{target:{value:'Started the report'}});
    const form=box.closest('form')!;
    fireEvent.submit(form);fireEvent.submit(form);fireEvent.submit(form);
    expect(posts).toHaveLength(1);
    release(json({saved:true}));
    expect(await screen.findByText('Saved.',undefined,WAIT)).toBeInTheDocument();
    await waitFor(()=>expect(screen.getByLabelText('What happened or what are you starting?')).toHaveValue(''),WAIT);
    expect(posts).toHaveLength(1);
  });

  it('keeps the words and says what failed when saving fails',async()=>{
    setup(async()=>json({error:'The journal is read only.'},400));
    const box=await screen.findByLabelText('What happened or what are you starting?',undefined,WAIT);
    fireEvent.change(box,{target:{value:'Words I must keep'}});
    fireEvent.submit(box.closest('form')!);
    expect(await screen.findByRole('alert',undefined,WAIT)).toHaveTextContent('The journal is read only.');
    expect(screen.getByLabelText('What happened or what are you starting?')).toHaveValue('Words I must keep');
  });
});
