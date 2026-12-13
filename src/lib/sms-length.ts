/** Approximate SMS segmentation (not a billing quote): GSM-7 extension characters
 * use two septets; Unicode/emoji use UTF-16 code units and multipart headers. */
export function estimateSmsSegments(text:string):number {
  const basic="@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
  const extension='\f^{}\\[~]|€';
  let units=0,gsm=true;
  for(const character of text){
    if(basic.includes(character))units++;
    else if(extension.includes(character))units+=2;
    else {gsm=false;break;}
  }
  if(!gsm)return Math.max(1,text.length<=70?1:Math.ceil(text.length/67));
  return Math.max(1,units<=160?1:Math.ceil(units/153));
}
