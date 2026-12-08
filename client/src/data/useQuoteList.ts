import {useCallback, useEffect, useRef, useState} from 'react';
import {api} from '@/api/http';
import {timeoutSignal} from '@/lib/timeoutSignal';
import type {ApiQuote} from '@/api/rest';
import {useQuotes} from './useQuotes';
import {refreshQuotes as refreshTradingQuotes, type Quote} from './quotes';

// Enabled only by the isolated site's build. Never writes to the trading quote store.
const separate = import.meta.env.VITE_SITE_LOCAL_QUOTES === 'true';
export function useQuoteList() {
  const tradingQuotes=useQuotes();
  const [listed,setListed]=useState<Quote[]>([]);
  const active=useRef(false), busy=useRef(false), previous=useRef<Quote[]>([]);
  const refresh=useCallback(async()=>{
    if(!separate)return refreshTradingQuotes();
    if(busy.current)return 0;
    busy.current=true;
    try{
      const result=await api<{quotes:ApiQuote[]}>('/quote-list',{auth:false,signal:timeoutSignal(15000)});
      if(!active.current)return 0;
      const next=result.quotes.filter(q=>q.bid>0&&q.ask>=q.bid&&Number.isFinite(Date.parse(q.time))).map(q=>{
        const last=previous.current.find(p=>p.symbol===q.symbol);
        return {symbol:q.symbol,bid:q.bid,ask:q.ask,changePct:0,
          direction:'flat' as const,tick:(last?.tick??0)+1,updatedAt:Date.parse(q.time)};
      });
      previous.current=next;setListed(next);return Date.now();
    }catch{return 0;}finally{busy.current=false;}
  },[]);
  useEffect(()=>{
    if(!separate)return;
    active.current=true;void refresh();
    const timer=setInterval(()=>{void refresh();},10000);
    return ()=>{active.current=false;clearInterval(timer);};
  },[refresh]);
  return {quotes:separate?listed:tradingQuotes,refreshQuotes:refresh};
}
