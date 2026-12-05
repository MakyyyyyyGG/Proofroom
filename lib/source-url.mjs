export function normalizeRepoUrl(value) {
  if(value==null || value==='')return '';
  if(typeof value!=='string')throw Error('Enter a GitHub repository URL.');
  const input=value.trim();
  if(!input)return '';
  const match=/^(?:(?:https:\/\/)?(?:www\.)?github\.com\/)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9._-]+)\/?$/i.exec(input);
  const name=match?.[2]?.replace(/\.git$/i,'');
  if(!match || !name || name==='.' || name==='..' || name.length>100 || /\.git$/i.test(name)) {
    throw Error('Enter a GitHub repository such as https://github.com/owner/repo. Use the repository root URL.');
  }
  return 'https://github.com/'+match[1]+'/'+name;
}
