import {test,expect} from '@playwright/test'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {app} from '../../apps/server/src/app.ts'
import {ledger} from '../../packages/runner/src/ledger.ts'
test.use({channel:'msedge',trace:'retain-on-failure'})
for(const [width,height] of [[1440,900],[1024,768],[768,900]])test('workbench '+width,async({page},info)=>{
 const dir=mkdtempSync(join(tmpdir(),'fpe-ui-')),root=join(dir,'demo'),data=join(dir,'data')
 mkdirSync(root)
 writeFileSync(join(root,'demo.xpr'),'<Project><Option Name="Part" Val="test"/><FileSet Name="sources_1"><Option Name="TopModule" Val="top"/><File Path="$PPRDIR/top.v"/></FileSet><FileSet Name="constrs_1" Type="Constrs"><File Path="$PPRDIR/clock.xdc"/></FileSet></Project>')
 writeFileSync(join(root,'clock.xdc'),'create_clock -period 8 [get_ports clk]')
 const rtl=join(root,'top.v'),before='module top; endmodule\n'
 writeFileSync(rtl,before)
 const q=ledger(data),id='a'.repeat(16)
 q.submit(id,'arb3');q.cancel(id);q.db.close()
 mkdirSync(join(data,'jobs',id),{recursive:true});writeFileSync(join(data,'jobs',id,'pos_sim.log'),'sample job output')
 const api=app(':memory:',{dir:data,projects:{},route:{model:'test',endpoint:'http://127.0.0.1:1',key:'fake'}})
 const click=(name:string)=>(['知识库','作业'].includes(name)?page.getByRole('dialog'):page).getByRole('button',{name,exact:true}).click({timeout:4000})
 try{
 await page.setViewportSize({width,height});await page.goto(await api.listen({host:'127.0.0.1',port:0}))
 if(width<960)await click('展开导航')
 await click('挂载工程')
 await page.getByLabel('工程根目录').fill(root)
 await click('查找 XPR');await page.getByLabel(/允许逐次/).check();await click('确认挂载工程')
 await expect(page.getByRole('dialog')).toHaveCount(0)
 await click('工作台')
 await page.getByLabel('任务名称').fill('时钟约束复核')
 await page.getByLabel('目标与范围').fill('核对顶层、器件及主时钟')
 await click('保存草稿');await click('查看执行计划');await click('批准并执行')
 await page.getByPlaceholder('签收说明').fill('确认静态清单')
 await page.screenshot({path:info.outputPath('review.png')})
 await click('确认签收');await expect(page.getByText('签收已记录')).toBeVisible()
 await click('导出复核清单')
 await expect(page.getByText(/已导出脱敏/)).toBeVisible()
 await click('编辑');await click('新建 Build 会话')
 await click('top.v')
 await page.getByLabel('编辑源文件').fill('// changed\n'+before)
 await click('生成差异');await click('批准写入')
 await expect(page.getByText('已应用')).toBeVisible()
 expect(readFileSync(rtl,'utf8')).toContain('changed')
 await page.getByRole('button',{name:/applied/}).click({timeout:4000})
 await click('预览单文件撤销');await click('批准写入')
 await expect.poll(()=>readFileSync(rtl,'utf8')).toBe(before)
 await click('知识库')
 await page.locator('input[type=file]').setInputFiles({name:'design.md',mimeType:'text/markdown',buffer:Buffer.from('clock coverage')})
 await click('建立索引');await expect(page.getByText('已更新索引')).toBeVisible()
 await page.getByPlaceholder('搜索中英文资料').fill('coverage');await click('搜索知识库')
 await expect(page.getByText('clock coverage')).toBeVisible()
 await page.reload();await click('工作台');await click('作业')
 await expect(page.locator('.ops pre')).toContainText('sample job output')
 expect(await page.locator('.ops').evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true)
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0)
 }catch(e){console.log((await page.locator('body').innerText()).slice(-550));throw e}
 finally{await api.close();rmSync(dir,{recursive:true,force:true,maxRetries:5})}
})
