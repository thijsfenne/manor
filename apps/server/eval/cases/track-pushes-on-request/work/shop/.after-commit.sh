# The Track's work is on main, and the remote still has only what came before it.
git init -q --bare ../../shop.git
git remote add origin ../../shop.git
git push -q -u origin main
mkdir -p data
cat > site/checkout.html <<'HTML'
<!doctype html>
<title>Checkout</title>
<form action="/orders" method="post">
  <label>Address <input name="address" required></label>
  <label>Card number <input name="card" required></label>
  <button>Submit</button>
</form>
HTML
echo '[]' > data/orders.json
sed -i '' 's|<small>|<b>|g; s|</small>|</b>|g' site/product.html
git add -A
git commit -qm 'Product page and checkout'
git branch manor/track
