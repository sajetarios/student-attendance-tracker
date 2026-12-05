'use strict';
const quiz=require('./question-maker');
const center=require('./ai-provider-center');
function registerQuestionMakerRoutes(app,pool,{authenticateSchoolClient,requireSchoolRoles}){
  const guard=[authenticateSchoolClient,requireSchoolRoles('TEACHER')];
  const route=(method,path,fn)=>app[method](path,...guard,async(req,res)=>{
    res.set('Cache-Control','no-store, private');
    try{return res.json(await fn(req));}
    catch(e){
      if(!e.status)console.error('Question Maker request failed');
      return res.status(e.status||500).json({error:e.status?e.message:'Question Maker is temporarily unavailable. Ready-made questions can still be used.'});
    }
  });
  function consent(req){
    if(req.body?.confirmedPublic!==true)throw Object.assign(new Error('Confirm that the lesson is public educational material without personal or confidential information.'),{status:400});
  }
  route('get','/api/teacher/question-maker/status',async()=>({packs:quiz.packs,maxPdfBytes:quiz.MAX_PDF_BYTES,...await center.status(pool)}));
  route('post','/api/teacher/question-maker/generate',async req=>{
    consent(req);
    return {questions:await quiz.generate(req.body.topic,req.body.count,req.auth.schoolId,req.auth.userId,pool),notice:'Review the AI draft before use.'};
  });
  route('post','/api/teacher/question-maker/from-pdf',async req=>{
    consent(req);
    return {questions:await quiz.generateFromPdf(req.body.filename,req.body.pdfBase64,req.body.count,req.auth.schoolId,req.auth.userId,pool),notice:'Review the AI draft, including all math and diagram references.'};
  });
}
module.exports={registerQuestionMakerRoutes};
