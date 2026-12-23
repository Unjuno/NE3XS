// Estimate P(reply within 30s AND observed rating >= 4) using mature exposures.
// Routing signals represent unrated replies as 3; never treat these as wins.
// The rate of actual helpfulness for unreviewed replies is unknown.
export function early(history, candidate, tag, lang, prior=6) {
  const topics=new Set(tag.toLowerCase().split(/[,、 ]+/).filter(Boolean));
  let n=0,hits=0,good=0,fast=0;
  for(const [topic,language,,skip,stars,,seconds,age] of history){
    if(!(age>=60))continue;
    const same=topic.toLowerCase().split(/[,、 ]+/).some(k=>topics.has(k));
    const weight=(language===lang?1:0.5)*(same?1:0.6);
    n+=weight;
    if(!skip && stars>0 && seconds!=null && seconds>=0 && seconds<=30)fast+=weight;
    if(!skip && stars>=4)good+=weight;
    if(!skip && stars>=4 && seconds!=null && seconds>=0 && seconds<=30)hits+=weight;
  }
  const response=Math.min(1,(candidate.answered+2)/(candidate.received+4));
  const rating=Math.min(1,(candidate.total+14)/(5*(candidate.count+4)));
  const probability=(hits+prior*response*rating*0.5)/(n+prior);
  return {probability,response,fast:(fast+prior*response*0.5)/(n+prior),helpful:(good+prior*response*rating)/(n+prior),confidence:n/(n+prior)};
}
export function rankEarly(original,prediction,load,strength=1,coverage=1){
  return original+strength*prediction.confidence*((prediction.probability+prediction.fast+1.75*prediction.helpful+coverage*prediction.response)*(1-0.6*load)-(0.975+0.5*coverage));
}
