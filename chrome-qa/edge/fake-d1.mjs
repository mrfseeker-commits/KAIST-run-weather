// Local test helper. In-memory SQLite only; no network, credentials or files.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export function fakeDB(sql=readFileSync(new URL('./team.sql',import.meta.url),'utf8')){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(sql);
  return {
    sqlite,
    prepare(sql){
      const statement=sqlite.prepare(sql);
      let args=[];
      return {
        bind(...values){args=values;return this},
        async first(){return statement.get(...args)??null},
        async all(){return {results:statement.all(...args).map(r=>({...r}))}},
        execute(){return {success:true,meta:statement.run(...args)}},
        async run(){return this.execute()}
      };
    },
    async batch(stmts){
      sqlite.exec('BEGIN IMMEDIATE');
      try{
        const result=stmts.map(s=>s.execute());
        sqlite.exec('COMMIT');
        return result;
      }catch(e){sqlite.exec('ROLLBACK');throw e}
    },
    close(){sqlite.close()}
  };
}
