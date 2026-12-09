import {useState} from 'react';
import {buildLoadReport} from '@/lib/loadReport';
export default function LoadDiagnostics() {
  const [report,setReport]=useState('');
  const [copied,setCopied]=useState(false);
  const inspect=()=>{
    const standalone=window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & {standalone?:boolean}).standalone === true;
    setReport(buildLoadReport(performance,window.location,navigator.userAgent,standalone));setCopied(false);
  };
  return <div className="fixed bottom-24 left-3 right-3 z-[10000] mx-auto max-w-lg rounded-xl border border-gray-300 bg-white p-3 text-black shadow-lg">
    <button type="button" className="text-[15px] text-accent" onClick={inspect}>Проверить время загрузки</button>
    {report && <><textarea aria-label="Диагностика загрузки" readOnly value={report} rows={10} className="mt-2 w-full border p-2 text-[12px]" onFocus={e=>e.currentTarget.select()} />
      <button type="button" className="mt-2 text-[15px] text-accent" onClick={async()=>{try{await navigator.clipboard.writeText(report);setCopied(true);}catch{setCopied(false);}}}>{copied?'Скопировано':'Скопировать'}</button>
    </>}
  </div>;
}
